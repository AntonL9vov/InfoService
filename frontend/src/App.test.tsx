import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { App } from "./App";

const { mockRequest } = vi.hoisted(() => ({ mockRequest: vi.fn() }));

vi.mock("./api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./api")>();
  return { ...actual, api: { request: mockRequest } };
});

type BackButtonFake = {
  show: ReturnType<typeof vi.fn>;
  hide: ReturnType<typeof vi.fn>;
  onClick: ReturnType<typeof vi.fn>;
  offClick: ReturnType<typeof vi.fn>;
  emitClick: () => void;
};

function backButtonFake(): BackButtonFake {
  let listener: (() => void) | undefined;
  return {
    show: vi.fn(),
    hide: vi.fn(),
    onClick: vi.fn((next: () => void) => {
      listener = next;
    }),
    offClick: vi.fn((current: () => void) => {
      if (listener === current) listener = undefined;
    }),
    emitClick: () => listener?.(),
  };
}

const reportSummary = {
  id: "report-1",
  name: "AI daily",
  enabled: true,
  next_run_at: "2026-08-11T06:00:00Z",
  source_count: 3,
};

const report = {
  id: "report-1",
  name: "AI daily",
  enabled: true,
  language: "ru" as const,
  lookback_hours: 24,
  ai_score_threshold: 7,
  max_items: 10,
  categories: ["AI"],
  exclusions: [],
  custom_instruction: "Только первоисточники",
  schedule_kind: "daily" as const,
  schedule_value: "09:00",
  timezone: "Europe/Moscow",
  next_run_at: "2026-08-11T06:00:00Z",
};

const bootstrap = {
  user: { telegram_user_id: 123456, language: "ru", timezone: "Europe/Moscow" },
  reports: [reportSummary],
  source_forms: [],
  schedule_kinds: ["daily", "weekdays", "weekly", "cron"],
  deepseek: {
    present: true,
    key_mask: "sk-…safe",
    validation_status: "valid",
    last_validated_at: null,
  },
};

describe("App dashboard and navigation", () => {
  let backButton: BackButtonFake;

  beforeEach(() => {
    mockRequest.mockReset();
    backButton = backButtonFake();
    window.Telegram = {
      WebApp: {
        initData: "signed",
        BackButton: backButton,
        MainButton: {},
        ready: vi.fn(),
        expand: vi.fn(),
      },
    };
  });

  afterEach(() => {
    delete window.Telegram;
  });

  it("renders owned report cards and opens the editor", async () => {
    mockRequest.mockResolvedValueOnce(bootstrap).mockResolvedValueOnce(report);
    render(<App />);

    const card = await screen.findByRole("button", { name: /AI daily/ });
    expect(card.textContent).toContain("3 источника");
    expect(card.textContent).toContain("Включён");
    fireEvent.click(card);

    expect(await screen.findByRole("heading", { name: "Настройка отчёта" })).not.toBeNull();
    expect(mockRequest).toHaveBeenNthCalledWith(2, "/api/v1/reports/report-1");
  });

  it("passes bootstrap source metadata into the active report source manager", async () => {
    const sourceForm = {
      type: "rss",
      label: "RSS",
      stability: "stable",
      fields: [
        { name: "name", label: "Название источника", input_type: "text", required: true, advanced: false, default: null, constraints: {}, options: [] },
        { name: "url", label: "Адрес RSS-ленты", input_type: "url", required: true, advanced: false, default: null, constraints: {}, options: [] },
        { name: "enabled", label: "Источник включён", input_type: "toggle", required: false, advanced: false, default: true, constraints: {}, options: [] },
      ],
    };
    const source = {
      id: "source-1",
      report_id: "report-1",
      source_type: "rss",
      display_name: "Python",
      enabled: true,
      config: { name: "Python", url: "https://example.com/feed", enabled: true },
    };
    mockRequest
      .mockResolvedValueOnce({ ...bootstrap, source_forms: [sourceForm] })
      .mockResolvedValueOnce(report)
      .mockResolvedValueOnce([source]);
    render(<App />);

    fireEvent.click(await screen.findByRole("button", { name: /AI daily/ }));

    expect(await screen.findByRole("heading", { name: "Источники" })).not.toBeNull();
    expect(await screen.findByText("Python")).not.toBeNull();
    expect(mockRequest).toHaveBeenNthCalledWith(3, "/api/v1/reports/report-1/sources");
  });

  it("uses Telegram BackButton to return to dashboard", async () => {
    mockRequest.mockResolvedValueOnce(bootstrap).mockResolvedValueOnce(report);
    render(<App />);

    fireEvent.click(await screen.findByRole("button", { name: /AI daily/ }));
    await screen.findByRole("heading", { name: "Настройка отчёта" });
    expect(backButton.show).toHaveBeenCalled();
    backButton.emitClick();

    expect(await screen.findByRole("heading", { name: "Мои отчёты" })).not.toBeNull();
  });

  it("renders loading, error with retry, and empty bootstrap states", async () => {
    let rejectBootstrap: ((reason: unknown) => void) | undefined;
    mockRequest.mockImplementationOnce(
      () => new Promise((_resolve, reject) => { rejectBootstrap = reject; }),
    );
    render(<App />);

    expect(screen.getByRole("status").textContent).toContain("Загружаем");
    rejectBootstrap?.(new Error("offline"));
    expect(await screen.findByRole("alert")).not.toBeNull();

    mockRequest.mockResolvedValueOnce({ ...bootstrap, reports: [] });
    fireEvent.click(screen.getByRole("button", { name: "Повторить" }));
    expect(await screen.findByText("У вас пока нет отчётов")).not.toBeNull();
  });

  it("opens report creation and global credentials navigation", async () => {
    mockRequest.mockResolvedValueOnce({ ...bootstrap, reports: [] });
    render(<App />);
    await screen.findByRole("heading", { name: "Мои отчёты" });

    fireEvent.click(screen.getByRole("button", { name: "Создать отчёт" }));
    expect(screen.getByRole("heading", { name: "Новый отчёт" })).not.toBeNull();
    backButton.emitClick();

    await screen.findByRole("heading", { name: "Мои отчёты" });
    fireEvent.click(screen.getByRole("button", { name: "API-ключи" }));
    expect(screen.getByRole("heading", { name: "API-ключи" })).not.toBeNull();
    expect(document.body.textContent).not.toContain("123456");
  });

  it("does not bootstrap again when returning from an editor", async () => {
    mockRequest.mockResolvedValueOnce(bootstrap).mockResolvedValueOnce(report);
    render(<App />);
    fireEvent.click(await screen.findByRole("button", { name: /AI daily/ }));
    await screen.findByRole("heading", { name: "Настройка отчёта" });
    backButton.emitClick();
    await screen.findByRole("heading", { name: "Мои отчёты" });

    await waitFor(() => expect(mockRequest).toHaveBeenCalledTimes(2));
  });

  it("ignores a stale report response after another report is opened", async () => {
    const secondSummary = { ...reportSummary, id: "report-2", name: "AI weekly" };
    const secondReport = { ...report, id: "report-2", name: "AI weekly" };
    let resolveFirst: ((value: typeof report) => void) | undefined;
    let resolveSecond: ((value: typeof report) => void) | undefined;
    mockRequest
      .mockResolvedValueOnce({ ...bootstrap, reports: [reportSummary, secondSummary] })
      .mockImplementationOnce(() => new Promise((resolve) => { resolveFirst = resolve; }))
      .mockImplementationOnce(() => new Promise((resolve) => { resolveSecond = resolve; }));
    render(<App />);

    fireEvent.click(await screen.findByRole("button", { name: /AI daily/ }));
    backButton.emitClick();
    fireEvent.click(await screen.findByRole("button", { name: /AI weekly/ }));
    await act(async () => { resolveFirst?.(report); });

    expect(screen.queryByDisplayValue("AI daily")).toBeNull();
    expect(screen.getByRole("status").textContent).toContain("Загружаем отчёт");

    await act(async () => { resolveSecond?.(secondReport); });
    expect(await screen.findByDisplayValue("AI weekly")).not.toBeNull();
  });

  it("does not reopen a created report when save completes after BackButton", async () => {
    const created = {
      ...report,
      id: "report-new",
      name: "Новый отчёт",
      categories: [],
      custom_instruction: null,
    };
    let resolveCreate: ((value: typeof created) => void) | undefined;
    mockRequest
      .mockResolvedValueOnce({ ...bootstrap, reports: [] })
      .mockImplementationOnce(() => new Promise((resolve) => { resolveCreate = resolve; }));
    render(<App />);
    await screen.findByRole("heading", { name: "Мои отчёты" });
    fireEvent.click(screen.getByRole("button", { name: "Создать отчёт" }));
    fireEvent.change(screen.getByLabelText("Название"), { target: { value: "Новый отчёт" } });
    fireEvent.click(screen.getByRole("button", { name: "Сохранить" }));

    backButton.emitClick();
    fireEvent.click(await screen.findByRole("button", { name: "API-ключи" }));
    await act(async () => { resolveCreate?.(created); });

    expect(screen.getByRole("heading", { name: "API-ключи" })).not.toBeNull();
    expect(screen.queryByRole("heading", { name: "Настройка отчёта" })).toBeNull();
  });

  it("does not reopen an edited report when save completes after BackButton", async () => {
    const saved = { ...report, name: "Поздний ответ" };
    let resolveSave: ((value: typeof saved) => void) | undefined;
    mockRequest
      .mockResolvedValueOnce(bootstrap)
      .mockResolvedValueOnce(report)
      .mockImplementationOnce(() => new Promise((resolve) => { resolveSave = resolve; }));
    render(<App />);
    fireEvent.click(await screen.findByRole("button", { name: /AI daily/ }));
    await screen.findByDisplayValue("AI daily");
    fireEvent.change(screen.getByLabelText("Название"), { target: { value: "Поздний ответ" } });
    fireEvent.click(screen.getByRole("button", { name: "Сохранить" }));

    backButton.emitClick();
    fireEvent.click(await screen.findByRole("button", { name: "API-ключи" }));
    await act(async () => { resolveSave?.(saved); });

    expect(screen.getByRole("heading", { name: "API-ключи" })).not.toBeNull();
  });

  it("does not force dashboard when delete completes after BackButton", async () => {
    let resolveDelete: (() => void) | undefined;
    mockRequest
      .mockResolvedValueOnce(bootstrap)
      .mockResolvedValueOnce(report)
      .mockImplementationOnce(() => new Promise<void>((resolve) => { resolveDelete = resolve; }));
    render(<App />);
    fireEvent.click(await screen.findByRole("button", { name: /AI daily/ }));
    await screen.findByDisplayValue("AI daily");
    fireEvent.click(screen.getByRole("button", { name: "Удалить отчёт" }));
    fireEvent.click(screen.getByRole("button", { name: "Да, удалить" }));

    backButton.emitClick();
    fireEvent.click(await screen.findByRole("button", { name: "API-ключи" }));
    await act(async () => { resolveDelete?.(); });

    expect(screen.getByRole("heading", { name: "API-ключи" })).not.toBeNull();
  });
});
