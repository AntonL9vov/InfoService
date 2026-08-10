import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type FakeTelegramWebApp = {
  initData: string;
  themeParams: Record<string, string>;
  BackButton: object;
  MainButton: object;
  ready: () => void;
  expand: () => void;
};

type TelegramWindow = Window & {
  Telegram?: { WebApp: FakeTelegramWebApp };
};

type TelegramModule = {
  telegram?: {
    ready: () => void;
    initData: () => string;
    theme: () => Record<string, string>;
    backButton: object | undefined;
    mainButton: object | undefined;
  };
};

const telegramWindow = window as TelegramWindow;

function fakeTelegram(initData: string): { WebApp: FakeTelegramWebApp } {
  return {
    WebApp: {
      initData,
      themeParams: { bg_color: "#ffffff" },
      BackButton: { show: vi.fn() },
      MainButton: { show: vi.fn() },
      ready: vi.fn(),
      expand: vi.fn(),
    },
  };
}

async function telegramModule(): Promise<TelegramModule> {
  return import("./telegram") as Promise<TelegramModule>;
}

describe("Telegram adapter", () => {
  beforeEach(() => {
    vi.resetModules();
  });

  afterEach(() => {
    delete telegramWindow.Telegram;
    vi.restoreAllMocks();
  });

  it("initializes the Mini App once and exposes only the required values", async () => {
    const fake = fakeTelegram("signed-init-data");
    telegramWindow.Telegram = fake;
    const adapter = (await telegramModule()).telegram;

    expect(adapter).toBeDefined();
    adapter!.ready();
    adapter!.ready();

    expect(fake.WebApp.ready).toHaveBeenCalledTimes(1);
    expect(fake.WebApp.expand).toHaveBeenCalledTimes(1);
    expect(adapter!.initData()).toBe("signed-init-data");
    expect(adapter!.theme()).toEqual({ bg_color: "#ffffff" });
    expect(adapter!.backButton).toBe(fake.WebApp.BackButton);
    expect(adapter!.mainButton).toBe(fake.WebApp.MainButton);
  });

  it("is safe outside Telegram", async () => {
    const adapter = (await telegramModule()).telegram;

    expect(adapter).toBeDefined();
    adapter!.ready();
    expect(adapter!.initData()).toBe("");
    expect(adapter!.theme()).toEqual({});
    expect(adapter!.backButton).toBeUndefined();
    expect(adapter!.mainButton).toBeUndefined();
  });
});
