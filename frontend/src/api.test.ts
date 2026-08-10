import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type TelegramWindow = Window & {
  Telegram?: {
    WebApp: {
      initData: string;
      ready: () => void;
      expand: () => void;
    };
  };
};

type ApiModule = {
  api?: {
    request: <T>(path: string, init?: RequestInit) => Promise<T>;
  };
  ApiError?: new (
    status: number,
    code: string,
    message: string,
    fields?: Record<string, string>,
  ) => Error;
  onUnauthorized?: (listener: () => void) => () => void;
};

const mockFetch = vi.fn();
const telegramWindow = window as TelegramWindow;

function fakeTelegram(initData: string) {
  return {
    WebApp: {
      initData,
      ready: vi.fn(),
      expand: vi.fn(),
    },
  };
}

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

async function apiModule(): Promise<ApiModule> {
  return import("./api") as Promise<ApiModule>;
}

describe("api client", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.stubEnv("VITE_API_BASE_URL", " https://api.example.ngrok.dev/ ");
    vi.stubGlobal("fetch", mockFetch);
    telegramWindow.Telegram = fakeTelegram("signed-init-data");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    mockFetch.mockReset();
    delete telegramWindow.Telegram;
  });

  it("sends initData without logging or exposing it in errors", async () => {
    mockFetch.mockResolvedValue(jsonResponse({ reports: [] }));
    const consoleError = vi.spyOn(console, "error");
    const client = (await apiModule()).api;

    expect(client).toBeDefined();
    await client!.request("/api/v1/bootstrap");

    const [url, request] = mockFetch.mock.calls[0] ?? [];
    expect(url).toBe("https://api.example.ngrok.dev/api/v1/bootstrap");
    expect((request?.headers as Headers).get("authorization")).toBe(
      "tma signed-init-data",
    );
    expect((request?.headers as Headers).get("ngrok-skip-browser-warning")).toBe("1");
    expect(consoleError).not.toHaveBeenCalled();
  });

  it("maps 401 to reopen guidance and 422 fields to ApiError", async () => {
    mockFetch
      .mockResolvedValueOnce(
        jsonResponse(
          {
            error: {
              code: "invalid_telegram_auth",
              message: "authorization is invalid",
            },
          },
          401,
        ),
      )
      .mockResolvedValueOnce(
        jsonResponse(
          {
            error: {
              code: "validation_error",
              message: "Проверьте поля",
              fields: { name: "Обязательное поле" },
            },
          },
          422,
        ),
      );
    const client = (await apiModule()).api;

    expect(client).toBeDefined();
    await expect(client!.request("/api/v1/bootstrap")).rejects.toMatchObject({
      status: 401,
      code: "invalid_telegram_auth",
      message: "Откройте Mini App заново",
    });
    await expect(
      client!.request("/api/v1/reports", { method: "POST", body: "{}" }),
    ).rejects.toMatchObject({
      status: 422,
      code: "validation_error",
      fields: { name: "Обязательное поле" },
    });
  });

  it("notifies mounted application listeners for every API 401 and cleans subscriptions", async () => {
    mockFetch.mockResolvedValue(jsonResponse({ error: { code: "expired", message: "expired" } }, 401));
    const module = await apiModule();
    const listener = vi.fn();
    const unsubscribe = module.onUnauthorized!(listener);

    await expect(module.api!.request("/api/v1/bootstrap")).rejects.toMatchObject({ status: 401 });
    expect(listener).toHaveBeenCalledTimes(1);

    unsubscribe();
    await expect(module.api!.request("/api/v1/bootstrap")).rejects.toMatchObject({ status: 401 });
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it("returns a safe ApiError for missing or invalid API configuration and network failures", async () => {
    vi.stubEnv("VITE_API_BASE_URL", undefined);
    const client = (await apiModule()).api;

    expect(client).toBeDefined();
    await expect(client!.request("/api/v1/bootstrap")).rejects.toMatchObject({
      status: 0,
      code: "api_configuration_error",
    });

    vi.stubEnv("VITE_API_BASE_URL", "not-a-url");
    await expect(client!.request("/api/v1/bootstrap")).rejects.toMatchObject({
      status: 0,
      code: "api_configuration_error",
    });

    vi.stubEnv("VITE_API_BASE_URL", "https://api.example.ngrok.dev");
    mockFetch.mockRejectedValue(new Error("signed-init-data must stay private"));
    await expect(client!.request("/api/v1/bootstrap")).rejects.not.toThrow(
      "signed-init-data",
    );
  });

  it("uses a stable error for a non-JSON API response", async () => {
    mockFetch.mockResolvedValue(
      new Response("upstream unavailable", { status: 503 }),
    );
    const client = (await apiModule()).api;

    expect(client).toBeDefined();
    await expect(client!.request("/api/v1/bootstrap")).rejects.toMatchObject({
      status: 503,
      code: "api_error",
      message: "Не удалось выполнить запрос.",
    });
  });

  it("sets JSON content type for a request body", async () => {
    mockFetch.mockResolvedValue(jsonResponse({ id: 1 }));
    const client = (await apiModule()).api;

    expect(client).toBeDefined();
    await client!.request("/api/v1/reports", { method: "POST", body: "{}" });
    const [url, request] = mockFetch.mock.calls[0] ?? [];
    expect(url).toBe("https://api.example.ngrok.dev/api/v1/reports");
    expect((request?.headers as Headers).get("content-type")).toBe(
      "application/json",
    );
  });

  it("accepts an empty successful delete response", async () => {
    mockFetch.mockResolvedValue(new Response(null, { status: 204 }));
    const client = (await apiModule()).api;

    expect(client).toBeDefined();
    await expect(
      client!.request<void>("/api/v1/reports/report-1", { method: "DELETE" }),
    ).resolves.toBeUndefined();
  });

  it("overrides caller-controlled security headers without combining their values", async () => {
    mockFetch.mockResolvedValue(jsonResponse({ id: 1 }));
    const client = (await apiModule()).api;

    expect(client).toBeDefined();
    await client!.request("/api/v1/reports", {
      method: "POST",
      body: "{}",
      headers: {
        authorization: "tma caller-value",
        "content-type": "text/plain",
        "ngrok-skip-browser-warning": "0",
        "x-request-id": "request-42",
      },
    });

    const sentHeaders = mockFetch.mock.calls[0]?.[1]?.headers;
    expect(sentHeaders).toBeInstanceOf(Headers);
    expect((sentHeaders as Headers).get("authorization")).toBe(
      "tma signed-init-data",
    );
    expect((sentHeaders as Headers).get("content-type")).toBe(
      "application/json",
    );
    expect((sentHeaders as Headers).get("ngrok-skip-browser-warning")).toBe("1");
    expect((sentHeaders as Headers).get("x-request-id")).toBe("request-42");
  });

  it("returns a safe error when caller headers cannot be normalized", async () => {
    const client = (await apiModule()).api;
    const secret = "signed-init-data\u0000invalid-header";

    expect(client).toBeDefined();
    const error = await client!
      .request("/api/v1/bootstrap", { headers: { "x-debug": secret } })
      .catch((reason: unknown) => reason);

    expect(error).toMatchObject({ status: 0, code: "invalid_request_headers" });
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).not.toContain(secret);
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it("returns a safe error when reading an API response fails", async () => {
    const secret = "response-body-secret";
    mockFetch.mockResolvedValue({
      ok: false,
      status: 503,
      text: vi.fn().mockRejectedValue(new Error(secret)),
    } as unknown as Response);
    const client = (await apiModule()).api;

    expect(client).toBeDefined();
    const error = await client!.request("/api/v1/bootstrap").catch((reason: unknown) => reason);

    expect(error).toMatchObject({
      status: 503,
      code: "invalid_response",
      message: "Не удалось выполнить запрос.",
    });
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).not.toContain(secret);
  });
});
