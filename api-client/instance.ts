/* eslint-disable no-unused-vars */
import {
  getAccessToken,
  refreshAccessToken,
  SessionExpiredError,
} from "@/api-client/session";
import axios, { AxiosRequestConfig, InternalAxiosRequestConfig } from "axios";

const baseURL = process.env.NEXT_PUBLIC_API_ORIGIN;
// Auth endpoints answer 401 for bad credentials, not for an expired session.
const REFRESH_EXCLUDED_ROUTES = ["/login", "/exchange", "/refresh", "/logout"];

type RetryableRequestConfig = InternalAxiosRequestConfig & {
  _retriedAfterRefresh?: boolean;
};

const instance = axios.create({
  baseURL,
  headers: {
    "Content-Type": "application/json",
  },
  withCredentials: true,
});

instance.interceptors.request.use((config) => {
  const token = getAccessToken();
  if (token) {
    config.headers.authorization = `Bearer ${token}`;
  }
  return config;
});

const bearerToken = (config: InternalAxiosRequestConfig) => {
  const header = config.headers?.authorization;
  return typeof header === "string" ? header.replace(/^Bearer /, "") : null;
};

instance.interceptors.response.use(
  (response) => response.data as any,
  async (error) => {
    const config = error.config as RetryableRequestConfig | undefined;
    const url = config?.url ?? "";

    if (
      error.response?.status !== 401 ||
      !config ||
      config._retriedAfterRefresh ||
      REFRESH_EXCLUDED_ROUTES.some((route) => url.includes(route))
    ) {
      return Promise.reject(error);
    }

    try {
      await refreshAccessToken(bearerToken(config));
    } catch (refreshError) {
      if (
        refreshError instanceof SessionExpiredError &&
        window.location.pathname !== "/login"
      ) {
        window.location.href = "/login";
      }
      return Promise.reject(error);
    }

    // The request interceptor attaches the freshly stored token on retry.
    config._retriedAfterRefresh = true;
    return instance.request(config);
  },
);

declare module "axios" {
  export interface AxiosInstance {
    // request<T = any>(config: AxiosRequestConfig): Promise<T>;
    postForm<T = any>(
      url: string,
      data?: any,
      config?: AxiosRequestConfig,
    ): Promise<T>;
    putForm<T = any>(
      url: string,
      data?: any,
      config?: AxiosRequestConfig,
    ): Promise<T>;

    get<T = any>(url: string, config?: AxiosRequestConfig): Promise<T>;
    delete<T = any>(url: string, config?: AxiosRequestConfig): Promise<T>;
    // head<T = any>(url: string, config?: AxiosRequestConfig): Promise<T>;
    post<T = any>(
      url: string,
      data?: any,
      config?: AxiosRequestConfig,
    ): Promise<T>;
    // put<T = any>(
    //   url: string,
    //   data?: any,
    //   config?: AxiosRequestConfig,
    // ): Promise<T>;
    // patch<T = any>(
    //   url: string,
    //   data?: any,
    //   config?: AxiosRequestConfig,
    // ): Promise<T>;
  }
}

export default instance;
