import { telegram } from "./telegram";
import type { ApiErrorFields, ApiErrorPayload } from "./types";

const REOPEN_MINI_APP_MESSAGE = "Откройте Mini App заново";
const GENERIC_API_ERROR_MESSAGE = "Не удалось выполнить запрос.";
const unauthorizedListeners = new Set<() => void>();

export function onUnauthorized(listener: () => void): () => void {
  unauthorizedListeners.add(listener);
  return () => unauthorizedListeners.delete(listener);
}

function notifyUnauthorized(): void {
  for (const listener of unauthorizedListeners) listener();
}

export class ApiError extends Error {
  readonly fields: ApiErrorFields | undefined;

  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    fields?: ApiErrorFields,
  ) {
    super(message);
    this.name = "ApiError";
    this.fields = fields;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function errorPayload(value: unknown): ApiErrorPayload | undefined {
  if (!isRecord(value) || !isRecord(value.error)) {
    return undefined;
  }

  const { code, message, fields } = value.error;
  if (typeof code !== "string" || typeof message !== "string") {
    return undefined;
  }

  if (!isRecord(fields) || !Object.values(fields).every((field) => typeof field === "string")) {
    return { code, message };
  }

  return { code, message, fields: fields as ApiErrorFields };
}

function apiBaseUrl(): string {
  const configuredUrl = import.meta.env.VITE_API_BASE_URL?.trim();
  if (!configuredUrl) {
    throw new ApiError(0, "api_configuration_error", GENERIC_API_ERROR_MESSAGE);
  }

  let url: URL;
  try {
    url = new URL(configuredUrl);
  } catch {
    throw new ApiError(0, "api_configuration_error", GENERIC_API_ERROR_MESSAGE);
  }

  if (
    (url.protocol !== "https:" && url.protocol !== "http:") ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  ) {
    throw new ApiError(0, "api_configuration_error", GENERIC_API_ERROR_MESSAGE);
  }

  return `${url.origin}${url.pathname.replace(/\/+$/, "")}`;
}

async function responsePayload(response: Response): Promise<unknown> {
  let body: string;
  try {
    body = await response.text();
  } catch {
    throw new ApiError(response.status, "invalid_response", GENERIC_API_ERROR_MESSAGE);
  }
  if (!body) {
    return undefined;
  }

  try {
    return JSON.parse(body) as unknown;
  } catch {
    return undefined;
  }
}

function apiError(status: number, payload: unknown): ApiError {
  const error = errorPayload(payload);
  if (status === 401) {
    notifyUnauthorized();
    return new ApiError(
      status,
      error?.code ?? "invalid_telegram_auth",
      REOPEN_MINI_APP_MESSAGE,
      error?.fields,
    );
  }

  return new ApiError(
    status,
    error?.code ?? "api_error",
    error?.message ?? GENERIC_API_ERROR_MESSAGE,
    error?.fields,
  );
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  if (!path.startsWith("/api/")) {
    throw new ApiError(0, "invalid_api_path", GENERIC_API_ERROR_MESSAGE);
  }

  const initData = telegram.initData();
  if (!initData) {
    notifyUnauthorized();
    throw new ApiError(401, "missing_telegram_auth", REOPEN_MINI_APP_MESSAGE);
  }

  let headers: Headers;
  try {
    headers = new Headers(init.headers);
    headers.set("Authorization", `tma ${initData}`);
    headers.set("ngrok-skip-browser-warning", "1");
    if (init.body !== undefined && init.body !== null) {
      headers.set("Content-Type", "application/json");
    }
  } catch {
    throw new ApiError(0, "invalid_request_headers", GENERIC_API_ERROR_MESSAGE);
  }

  const url = `${apiBaseUrl()}${path}`;
  let response: Response;
  try {
    response = await fetch(url, { ...init, headers });
  } catch {
    throw new ApiError(0, "network_error", GENERIC_API_ERROR_MESSAGE);
  }

  const payload = await responsePayload(response);
  if (!response.ok) {
    throw apiError(response.status, payload);
  }
  if (response.status === 204) {
    return undefined as T;
  }
  if (payload === undefined) {
    throw new ApiError(response.status, "invalid_response", GENERIC_API_ERROR_MESSAGE);
  }

  return payload as T;
}

export const api = { request };
