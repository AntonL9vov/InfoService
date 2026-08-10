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

    expect(mockFetch).toHaveBeenCalledWith(
      "https://api.example.ngrok.dev/api/v1/bootstrap",
      expect.objectContaining({
        headers: expect.objectContaining({
          Authorization: "tma signed-init-data",
          "ngrok-skip-browser-warning": "1",
        }),
      }),
    );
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
    expect(mockFetch).toHaveBeenCalledWith(
      "https://api.example.ngrok.dev/api/v1/reports",
      expect.objectContaining({
        headers: expect.objectContaining({ "Content-Type": "application/json" }),
      }),
    );
  });
});
