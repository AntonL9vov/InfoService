import type { TelegramThemeParams, TelegramWebApp } from "./types";

let isReady = false;

type MainButtonLike = {
  setText?: (text: string) => void;
  show?: () => void;
  hide?: () => void;
  enable?: () => void;
  disable?: () => void;
  showProgress?: (leaveActive?: boolean) => void;
  hideProgress?: () => void;
  onClick?: (callback: () => void) => void;
  offClick?: (callback: () => void) => void;
};

export type TelegramMainButtonConfiguration = {
  text: string;
  enabled: boolean;
  busy?: boolean;
  onClick: () => void;
};

type MainButtonRegistration = TelegramMainButtonConfiguration & {
  id: number;
  priority: number;
};

let registrationId = 0;
const mainButtonRegistrations = new Map<number, MainButtonRegistration>();
const closingRegistrations = new Map<number, boolean>();
let activeButton: MainButtonLike | undefined;
let activeCallback: (() => void) | undefined;

function webApp(): TelegramWebApp | undefined {
  return window.Telegram?.WebApp;
}

function applyMainButton(): void {
  const button = webApp()?.MainButton as MainButtonLike | undefined;
  if (activeButton && activeCallback) activeButton.offClick?.(activeCallback);
  activeButton = button;
  activeCallback = undefined;
  if (!button) return;

  const current = [...mainButtonRegistrations.values()].sort((left, right) => (
    right.priority - left.priority || right.id - left.id
  ))[0];
  if (!current) {
    button.hideProgress?.();
    button.hide?.();
    return;
  }

  activeCallback = current.onClick;
  button.setText?.(current.text);
  button.show?.();
  if (current.busy) button.showProgress?.(false);
  else button.hideProgress?.();
  if (current.enabled && !current.busy) button.enable?.();
  else button.disable?.();
  button.onClick?.(current.onClick);
}

function applyClosingConfirmation(): void {
  const app = webApp();
  if (!app) return;
  if ([...closingRegistrations.values()].some(Boolean)) app.enableClosingConfirmation?.();
  else app.disableClosingConfirmation?.();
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

  bindMainButton(configuration: TelegramMainButtonConfiguration, priority = 0): () => void {
    const id = ++registrationId;
    mainButtonRegistrations.set(id, { ...configuration, id, priority });
    applyMainButton();
    let active = true;
    return () => {
      if (!active) return;
      active = false;
      mainButtonRegistrations.delete(id);
      applyMainButton();
    };
  },

  bindClosingConfirmation(dirty: boolean): () => void {
    const id = ++registrationId;
    closingRegistrations.set(id, dirty);
    applyClosingConfirmation();
    let active = true;
    return () => {
      if (!active) return;
      active = false;
      closingRegistrations.delete(id);
      applyClosingConfirmation();
    };
  },

  hideMainButton(): void {
    if (mainButtonRegistrations.size === 0) applyMainButton();
  },

  close(): void {
    webApp()?.close?.();
  },

  haptic(kind: "success" | "error" | "selection"): void {
    const feedback = webApp()?.HapticFeedback;
    if (!feedback) return;
    if (kind === "selection") feedback.selectionChanged?.();
    else feedback.notificationOccurred?.(kind);
  },

  theme(): TelegramThemeParams {
    return webApp()?.themeParams ?? {};
  },
};
