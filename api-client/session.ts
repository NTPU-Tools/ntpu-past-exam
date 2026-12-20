import { eraseCookie, getCookie, setCookie } from "@/utils/cookie";
import axios from "axios";

// The access token stays in a readable cookie so a reload or a new tab can
// reuse it without a round trip. The refresh token lives only in the
// backend's HttpOnly `ntpu-past-exam-refresh-token-v2` cookie (Path=/refresh).
const baseURL = process.env.NEXT_PUBLIC_API_ORIGIN;
export const ACCESS_TOKEN_COOKIE = "ntpu-past-exam-access-token";
// Written by the pre-v2 frontend; the backend no longer accepts it.
const LEGACY_REFRESH_TOKEN_COOKIE = "ntpu-past-exam-refresh-token";
const ACCESS_TOKEN_COOKIE_DAYS = 30;
const REFRESH_LOCK_NAME = "ntpu-past-exam-refresh";
const AUTH_TIMEOUT_MS = 30_000;

export const CSRF_HEADERS = { "X-CSRF-Protection": "1" } as const;

interface TokenResponse {
  access_token: string;
  token_type: string;
}

export interface Verification {
  admin?: string[];
  visible_departments?: string[];
}

export class SessionExpiredError extends Error {
  constructor() {
    super("The refresh session is no longer valid");
    this.name = "SessionExpiredError";
  }
}

export function getAccessToken(): string | null {
  return getCookie(ACCESS_TOKEN_COOKIE) || null;
}

export function storeAccessToken(token: string) {
  setCookie(ACCESS_TOKEN_COOKIE, token, ACCESS_TOKEN_COOKIE_DAYS);
  eraseCookie(LEGACY_REFRESH_TOKEN_COOKIE);
}

export function clearSessionCookies() {
  eraseCookie(ACCESS_TOKEN_COOKIE);
  eraseCookie(LEGACY_REFRESH_TOKEN_COOKIE);
}

const isAuthRejection = (error: unknown) => {
  const status = axios.isAxiosError(error) ? error.response?.status : undefined;
  return status === 401 || status === 403;
};

let refreshPromise: Promise<string> | null = null;

/**
 * Exchange the HttpOnly refresh cookie for a new access token.
 *
 * The backend rotates the refresh token on every call and rejects the old one,
 * so concurrent refreshes must never replay the same cookie: calls are
 * deduplicated inside a tab and serialized across tabs with a Web Lock.
 *
 * @param staleToken the access token that was just rejected. If another tab
 *   has already replaced it, that newer token is returned without refreshing.
 * @throws SessionExpiredError when the backend rejects the refresh session.
 */
export function refreshAccessToken(staleToken?: string | null): Promise<string> {
  if (refreshPromise) return refreshPromise;

  const rotatedElsewhere = () => {
    const current = getAccessToken();
    return current && current !== staleToken ? current : null;
  };

  const requestRefresh = async () => {
    const alreadyRotated = rotatedElsewhere();
    if (alreadyRotated) return alreadyRotated;

    try {
      // `request` keeps axios' real AxiosResponse typing; instance.ts augments
      // `post` to return the unwrapped body, which only its interceptor does.
      const { data } = await axios.request<TokenResponse>({
        method: "POST",
        url: "/refresh",
        baseURL,
        headers: CSRF_HEADERS,
        timeout: AUTH_TIMEOUT_MS,
        withCredentials: true,
      });
      if (!data?.access_token) {
        throw new Error("Refresh response did not include an access token");
      }
      storeAccessToken(data.access_token);
      return data.access_token;
    } catch (error) {
      if (!isAuthRejection(error)) throw error;
      // Without Web Locks another tab may have won the rotation race.
      const winner = rotatedElsewhere();
      if (winner) return winner;
      clearSessionCookies();
      throw new SessionExpiredError();
    }
  };

  const locks = typeof navigator !== "undefined" ? navigator.locks : undefined;
  const pending: Promise<string> = (
    locks
      ? locks.request(REFRESH_LOCK_NAME, () => requestRefresh())
      : requestRefresh()
  ) as Promise<string>;
  const shared = pending.finally(() => {
    refreshPromise = null;
  });
  refreshPromise = shared;
  return shared;
}

const requestVerification = (token: string) =>
  fetch(`${baseURL}/verify-token`, {
    headers: { Authorization: `Bearer ${token}` },
  });

/**
 * Verify the current session, refreshing an expired or missing access token
 * once. Resolves to null when the user has to sign in again.
 */
export async function verifySession(): Promise<Verification | null> {
  const token = getAccessToken();
  if (token) {
    const response = await requestVerification(token);
    if (response.ok) return response.json();
    if (response.status !== 401) {
      throw new Error(`verify-token failed with ${response.status}`);
    }
  }

  let refreshed: string;
  try {
    refreshed = await refreshAccessToken(token);
  } catch (error) {
    if (error instanceof SessionExpiredError) return null;
    throw error;
  }

  const response = await requestVerification(refreshed);
  return response.ok ? response.json() : null;
}

/** Revoke the server-side refresh session and drop every local token. */
export async function logoutSession() {
  try {
    await axios.request({
      method: "POST",
      url: "/refresh/logout",
      baseURL,
      headers: CSRF_HEADERS,
      timeout: AUTH_TIMEOUT_MS,
      withCredentials: true,
    });
  } finally {
    clearSessionCookies();
  }
}
