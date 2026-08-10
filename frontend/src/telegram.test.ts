import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type FakeTelegramWebApp = {
  initData: string;
  themeParams: Record<string, string>;
  BackButton: object;
  MainButton: object;
  ready: () => void;
  expand: () => void;
  close?: () => void;
  enableClosingConfirmation?: () => void;
  disableClosingConfirmation?: () => void;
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
    close: () => void;
    bindMainButton: (
      configuration: { text: string; enabled: boolean; onClick: () => void },
      priority?: number,
    ) => () => void;
    bindClosingConfirmation: (dirty: boolean) => () => void;
    hideMainButton: () => void;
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

  it("gives the highest-priority editor exclusive MainButton ownership and restores the parent", async () => {
    let listener: (() => void) | undefined;
    const mainButton = {
      setText: vi.fn(),
      show: vi.fn(),
      hide: vi.fn(),
      enable: vi.fn(),
      disable: vi.fn(),
      onClick: vi.fn((next: () => void) => { listener = next; }),
      offClick: vi.fn((current: () => void) => {
        if (listener === current) listener = undefined;
      }),
    };
    telegramWindow.Telegram = fakeTelegram("signed");
    telegramWindow.Telegram.WebApp.MainButton = mainButton;
    const adapter = (await telegramModule()).telegram!;
    const parent = vi.fn();
    const child = vi.fn();

    const releaseParent = adapter.bindMainButton({ text: "Сохранить отчёт", enabled: true, onClick: parent }, 10);
    const releaseChild = adapter.bindMainButton({ text: "Сохранить источник", enabled: true, onClick: child }, 20);
    listener?.();

    expect(child).toHaveBeenCalledTimes(1);
    expect(parent).not.toHaveBeenCalled();
    expect(mainButton.setText).toHaveBeenLastCalledWith("Сохранить источник");

    releaseChild();
    listener?.();
    expect(parent).toHaveBeenCalledTimes(1);
    expect(mainButton.setText).toHaveBeenLastCalledWith("Сохранить отчёт");
    releaseParent();
    expect(mainButton.hide).toHaveBeenCalled();
  });

  it("keeps closing confirmation enabled while any mounted form is dirty", async () => {
    const enableClosingConfirmation = vi.fn();
    const disableClosingConfirmation = vi.fn();
    const close = vi.fn();
    telegramWindow.Telegram = fakeTelegram("signed");
    Object.assign(telegramWindow.Telegram.WebApp, {
      enableClosingConfirmation,
      disableClosingConfirmation,
      close,
    });
    const adapter = (await telegramModule()).telegram!;

    const releasePristine = adapter.bindClosingConfirmation(false);
    const releaseDirty = adapter.bindClosingConfirmation(true);
    expect(enableClosingConfirmation).toHaveBeenCalled();
    const disableCalls = disableClosingConfirmation.mock.calls.length;

    releasePristine();
    expect(disableClosingConfirmation).toHaveBeenCalledTimes(disableCalls);
    releaseDirty();
    expect(disableClosingConfirmation).toHaveBeenCalled();
    adapter.close();
    expect(close).toHaveBeenCalledTimes(1);
  });

  it("explicitly hides an unowned MainButton on dashboard-like screens", async () => {
    const hide = vi.fn();
    telegramWindow.Telegram = fakeTelegram("signed");
    telegramWindow.Telegram.WebApp.MainButton = { hide };
    const adapter = (await telegramModule()).telegram!;

    adapter.hideMainButton();

    expect(hide).toHaveBeenCalledTimes(1);
  });
});
