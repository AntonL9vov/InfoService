import type { TelegramThemeParams, TelegramWebApp } from "./types";

let isReady = false;

function webApp(): TelegramWebApp | undefined {
  return window.Telegram?.WebApp;
}

export const telegram = {
  ready(): void {
    if (isReady) {
      return;
    }

    isReady = true;
    const app = webApp();
    app?.ready();
    app?.expand();
  },

  initData(): string {
    return webApp()?.initData ?? "";
  },

  get backButton(): object | undefined {
    return webApp()?.BackButton;
  },

  get mainButton(): object | undefined {
    return webApp()?.MainButton;
  },

  theme(): TelegramThemeParams {
    return webApp()?.themeParams ?? {};
  },
};
