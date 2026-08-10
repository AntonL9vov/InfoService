export type ApiErrorFields = Record<string, string>;

export type ApiErrorPayload = {
  code: string;
  message: string;
  fields?: ApiErrorFields;
};

export type TelegramThemeParams = Record<string, string | undefined>;

export type TelegramWebApp = {
  initData: string;
  themeParams?: TelegramThemeParams;
  BackButton?: object;
  MainButton?: object;
  ready(): void;
  expand(): void;
};

declare global {
  interface Window {
    Telegram?: {
      WebApp: TelegramWebApp;
    };
  }
}
