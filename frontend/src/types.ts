export type ApiErrorFields = Record<string, string>;

export type ApiErrorPayload = {
  code: string;
  message: string;
  fields?: ApiErrorFields;
};

export type SourceInputType = "text" | "url" | "number" | "toggle" | "select" | "string_list";

export type SourceFieldOption = {
  value: string;
  label: string;
};

export type SourceFieldDefinition = {
  name: string;
  label: string;
  input_type: SourceInputType;
  required: boolean;
  advanced: boolean;
  default: unknown;
  constraints: Record<string, number>;
  options: SourceFieldOption[];
};

export type SourceFormDefinition = {
  type: string;
  label: string;
  stability: string;
  fields: SourceFieldDefinition[];
};

export type SourceResponse = {
  id: string;
  report_id: string;
  source_type: string;
  display_name: string;
  enabled: boolean;
  config: Record<string, unknown>;
};

export type SourceWriteRequest = {
  source_type: string;
  enabled: boolean;
  config: Record<string, unknown>;
};

export type TelegramThemeParams = Record<string, string | undefined>;

export type TelegramHapticFeedback = {
  impactOccurred?(style: "light" | "medium" | "heavy" | "rigid" | "soft"): void;
  notificationOccurred?(type: "error" | "success" | "warning"): void;
  selectionChanged?(): void;
};

export type TelegramWebApp = {
  initData: string;
  themeParams?: TelegramThemeParams;
  BackButton?: object;
  MainButton?: object;
  HapticFeedback?: TelegramHapticFeedback;
  ready(): void;
  expand(): void;
  close?(): void;
  enableClosingConfirmation?(): void;
  disableClosingConfirmation?(): void;
};

declare global {
  interface Window {
    Telegram?: {
      WebApp: TelegramWebApp;
    };
  }
}
