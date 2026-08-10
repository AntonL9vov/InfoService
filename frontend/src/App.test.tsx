import { fireEvent, render, screen, waitFor } from "@testing-library/react";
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
});
