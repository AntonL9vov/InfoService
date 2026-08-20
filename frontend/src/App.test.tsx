import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ApiError } from "./api";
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
  min_items: 3,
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
    expect(screen.getByLabelText("Отчёт «AI daily» включён")).not.toBeNull();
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
    backButton.emitClick();
    expect((await screen.findByRole("button", { name: /AI daily/ })).textContent).toContain("1 источник");
  });

  it("blocks Back while a source mutation is pending", async () => {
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
    let resolveToggle: ((value: typeof source) => void) | undefined;
    mockRequest
      .mockResolvedValueOnce({ ...bootstrap, source_forms: [sourceForm] })
      .mockResolvedValueOnce(report)
      .mockResolvedValueOnce([source])
      .mockImplementationOnce(() => new Promise((resolve) => { resolveToggle = resolve; }));
    render(<App />);
    fireEvent.click(await screen.findByRole("button", { name: /AI daily/ }));
    fireEvent.click(await screen.findByRole("button", { name: "Отключить Python" }));

    expect((screen.getByRole("button", { name: "Назад" }) as HTMLButtonElement).disabled).toBe(true);
    backButton.emitClick();
    expect(screen.getByRole("heading", { name: "Настройка отчёта" })).not.toBeNull();

    await act(async () => resolveToggle?.({
      ...source,
      enabled: false,
      config: { ...source.config, enabled: false },
    }));
    await waitFor(() => expect((screen.getByRole("button", { name: "Назад" }) as HTMLButtonElement).disabled).toBe(false));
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
    expect(await screen.findByText("Соберём первый отчёт")).not.toBeNull();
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

  it("projects bootstrap credential status before retaining application state", async () => {
    const response = {
      ...bootstrap,
      deepseek: {
        ...bootstrap.deepseek,
        key_mask: "abc…defg",
        ciphertext: "forbidden-ciphertext",
        model: "forbidden-model",
        base_url: "https://forbidden.example",
      },
    };
    mockRequest.mockResolvedValueOnce(response);
    render(<App />);
    await screen.findByRole("heading", { name: "Мои отчёты" });

    Object.assign(response.deepseek, {
      present: false,
      key_mask: "sk-live-secret…abcd",
      ciphertext: "changed-forbidden-ciphertext",
    });
    fireEvent.click(screen.getByRole("button", { name: "API-ключи" }));

    expect(screen.getByText("abc…defg")).not.toBeNull();
    expect(document.body.textContent).not.toContain("sk-live-secret");
    expect(document.body.textContent).not.toContain("forbidden");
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

  it("blocks Back during report creation and caches the completed create", async () => {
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

    expect((screen.getByRole("button", { name: "Назад" }) as HTMLButtonElement).disabled).toBe(true);
    backButton.emitClick();
    expect(screen.getByRole("heading", { name: "Новый отчёт" })).not.toBeNull();
    await act(async () => { resolveCreate?.(created); });

    await waitFor(() => expect((screen.getByRole("button", { name: "Назад" }) as HTMLButtonElement).disabled).toBe(false));
    backButton.emitClick();
    expect((await screen.findByRole("button", { name: /Новый отчёт/ })).textContent).toContain("0 источников");
  });

  it("keeps Back blocked while an ambiguous report create needs reconciliation", async () => {
    mockRequest
      .mockResolvedValueOnce({ ...bootstrap, reports: [] })
      .mockRejectedValueOnce(new ApiError(0, "network_error", "Не удалось выполнить запрос."))
      .mockResolvedValueOnce({ reports: [] });
    render(<App />);
    await screen.findByRole("heading", { name: "Мои отчёты" });
    fireEvent.click(screen.getByRole("button", { name: "Создать отчёт" }));
    fireEvent.change(screen.getByLabelText("Название"), { target: { value: "Неопределённый отчёт" } });
    fireEvent.click(screen.getByRole("button", { name: "Сохранить" }));

    await screen.findByRole("button", { name: "Проверить ещё раз" });
    expect((screen.getByRole("button", { name: "Назад" }) as HTMLButtonElement).disabled).toBe(true);
    backButton.emitClick();
    expect(screen.getByRole("heading", { name: "Новый отчёт" })).not.toBeNull();
  });

  it("blocks Back during report update and caches the completed update", async () => {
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

    expect((screen.getByRole("button", { name: "Назад" }) as HTMLButtonElement).disabled).toBe(true);
    backButton.emitClick();
    expect(screen.getByRole("heading", { name: "Настройка отчёта" })).not.toBeNull();
    await act(async () => { resolveSave?.(saved); });

    await waitFor(() => expect((screen.getByRole("button", { name: "Назад" }) as HTMLButtonElement).disabled).toBe(false));
    backButton.emitClick();
    expect(await screen.findByRole("button", { name: /Поздний ответ/ })).not.toBeNull();
  });

  it("blocks Back during report delete and removes the cached summary", async () => {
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

    expect((screen.getByRole("button", { name: "Назад" }) as HTMLButtonElement).disabled).toBe(true);
    backButton.emitClick();
    expect(screen.getByRole("heading", { name: "Настройка отчёта" })).not.toBeNull();
    await act(async () => { resolveDelete?.(); });

    expect(await screen.findByText("Соберём первый отчёт")).not.toBeNull();
  });

  it("blocks Back while credential PUT is pending", async () => {
    let resolvePut: ((value: typeof bootstrap.deepseek) => void) | undefined;
    mockRequest
      .mockResolvedValueOnce({
        ...bootstrap,
        deepseek: { present: false, key_mask: null, validation_status: null, last_validated_at: null },
      })
      .mockImplementationOnce(() => new Promise((resolve) => { resolvePut = resolve; }));
    render(<App />);
    await screen.findByRole("heading", { name: "Мои отчёты" });
    fireEvent.click(screen.getByRole("button", { name: "API-ключи" }));
    fireEvent.change(screen.getByLabelText("Новый ключ"), { target: { value: "pending-key" } });
    fireEvent.click(screen.getByRole("button", { name: "Сохранить ключ" }));

    expect((screen.getByRole("button", { name: "Назад" }) as HTMLButtonElement).disabled).toBe(true);
    backButton.emitClick();
    expect(screen.getByRole("heading", { name: "API-ключи" })).not.toBeNull();

    await act(async () => resolvePut?.(bootstrap.deepseek));
    await waitFor(() => expect((screen.getByRole("button", { name: "Назад" }) as HTMLButtonElement).disabled).toBe(false));
  });

  it("blocks Back while credential DELETE is pending", async () => {
    let resolveDelete: (() => void) | undefined;
    mockRequest
      .mockResolvedValueOnce(bootstrap)
      .mockImplementationOnce(() => new Promise<void>((resolve) => { resolveDelete = resolve; }));
    render(<App />);
    await screen.findByRole("heading", { name: "Мои отчёты" });
    fireEvent.click(screen.getByRole("button", { name: "API-ключи" }));
    fireEvent.click(screen.getByRole("button", { name: "Удалить ключ" }));
    fireEvent.click(screen.getByRole("button", { name: "Да, удалить" }));

    expect((screen.getByRole("button", { name: "Назад" }) as HTMLButtonElement).disabled).toBe(true);
    backButton.emitClick();
    expect(screen.getByRole("heading", { name: "API-ключи" })).not.toBeNull();

    await act(async () => resolveDelete?.());
    await waitFor(() => expect((screen.getByRole("button", { name: "Назад" }) as HTMLButtonElement).disabled).toBe(false));
  });

  it("shows reopen guidance and closes the Mini App after any bootstrap 401", async () => {
    const close = vi.fn();
    window.Telegram!.WebApp.close = close;
    mockRequest.mockRejectedValueOnce(
      new ApiError(401, "invalid_telegram_auth", "Откройте Mini App заново"),
    );

    render(<App />);

    expect(await screen.findByText("Откройте Mini App заново")).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Закрыть" }));
    expect(close).toHaveBeenCalledTimes(1);
  });

  it("replaces an editor with reopen guidance and hides BackButton after a mutation 401", async () => {
    mockRequest
      .mockResolvedValueOnce({ ...bootstrap, deepseek: { ...bootstrap.deepseek, present: false, key_mask: null } })
      .mockRejectedValueOnce(new ApiError(401, "invalid_telegram_auth", "Откройте Mini App заново"));
    render(<App />);
    await screen.findByRole("heading", { name: "Мои отчёты" });
    fireEvent.click(screen.getByRole("button", { name: "API-ключи" }));
    fireEvent.change(screen.getByLabelText("Новый ключ"), { target: { value: "private-draft" } });
    fireEvent.click(screen.getByRole("button", { name: "Сохранить ключ" }));

    expect(await screen.findByText("Откройте Mini App заново")).not.toBeNull();
    expect(document.body.textContent).not.toContain("private-draft");
    expect(backButton.hide.mock.invocationCallOrder.at(-1)).toBeGreaterThan(
      backButton.show.mock.invocationCallOrder.at(-1) ?? 0,
    );
  });

  it("asks before leaving a credential draft and clears it after confirmation", async () => {
    mockRequest.mockResolvedValueOnce(bootstrap);
    render(<App />);
    await screen.findByRole("heading", { name: "Мои отчёты" });
    fireEvent.click(screen.getByRole("button", { name: "API-ключи" }));
    const input = screen.getByLabelText("Новый ключ") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "temporary-secret" } });

    act(() => backButton.emitClick());
    expect(screen.getByRole("dialog").textContent).not.toContain("temporary-secret");
    expect(screen.getByRole("heading", { name: "API-ключи" })).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Да, выйти" }));

    expect(await screen.findByRole("heading", { name: "Мои отчёты" })).not.toBeNull();
    expect(input.value).toBe("");
    expect(document.body.textContent).not.toContain("temporary-secret");
  });

  it("suspends native and stale Telegram credential saves while exit confirmation is open", async () => {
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
    window.Telegram!.WebApp.MainButton = mainButton;
    mockRequest.mockResolvedValueOnce({
      ...bootstrap,
      deepseek: { present: false, key_mask: null, validation_status: null, last_validated_at: null },
    });
    render(<App />);
    await screen.findByRole("heading", { name: "Мои отчёты" });
    fireEvent.click(screen.getByRole("button", { name: "API-ключи" }));
    fireEvent.change(screen.getByLabelText("Новый ключ"), { target: { value: "private-draft" } });
    const staleSave = listener;

    act(() => backButton.emitClick());
    expect(screen.getAllByRole("dialog")).toHaveLength(1);
    expect(screen.getByRole("heading", { name: "Выйти без сохранения?" })).not.toBeNull();
    expect((screen.getByRole("button", { name: "Сохранить ключ" }) as HTMLButtonElement).disabled).toBe(true);
    staleSave?.();

    expect(screen.getAllByRole("dialog")).toHaveLength(1);
    expect(mockRequest).toHaveBeenCalledTimes(1);
  });

  it("adopts credential report-enable and report-disable implications", async () => {
    const disabledReport = { ...reportSummary, enabled: false };
    const savedStatus = {
      ...bootstrap.deepseek,
      present: true,
      key_mask: "sk-…next",
      validation_status: "unknown",
    };
    mockRequest
      .mockResolvedValueOnce({ ...bootstrap, reports: [disabledReport], deepseek: { ...bootstrap.deepseek, present: false, key_mask: null } })
      .mockResolvedValueOnce(savedStatus)
      .mockResolvedValueOnce(undefined);
    render(<App />);
    await screen.findByRole("heading", { name: "Мои отчёты" });
    fireEvent.click(screen.getByRole("button", { name: "API-ключи" }));
    fireEvent.change(screen.getByLabelText("Новый ключ"), { target: { value: "replacement" } });
    fireEvent.click(screen.getByRole("button", { name: "Сохранить ключ" }));
    await screen.findByText("sk-…next");
    backButton.emitClick();
    expect(((await screen.findByLabelText("Отчёт «AI daily» включён")) as HTMLInputElement).checked).toBe(true);

    fireEvent.click(screen.getByRole("button", { name: "API-ключи" }));
    fireEvent.click(screen.getByRole("button", { name: "Удалить ключ" }));
    fireEvent.click(screen.getByRole("button", { name: "Да, удалить" }));
    await screen.findByText(/DeepSeek удалён/);
    backButton.emitClick();
    expect(((await screen.findByLabelText("Отчёт «AI daily» включён")) as HTMLInputElement).checked).toBe(false);
  });
});

describe("App dashboard status and deep links", () => {
  beforeEach(() => {
    mockRequest.mockReset();
    window.history.replaceState(null, "", "/");
  });

  it("shows the last run outcome on report cards", async () => {
    mockRequest.mockResolvedValueOnce({
      ...bootstrap,
      reports: [{
        ...reportSummary,
        last_run: { status: "succeeded", items_selected: 5, finished_at: "2026-08-20T06:04:00Z" },
      }],
    });
    render(<App />);

    const card = await screen.findByRole("button", { name: /AI daily/ });
    expect(card.textContent).toContain("Последний запуск: 5 материалов");
  });

  it("marks a failed last run on the card", async () => {
    mockRequest.mockResolvedValueOnce({
      ...bootstrap,
      reports: [{
        ...reportSummary,
        last_run: { status: "failed", items_selected: 0, finished_at: null },
      }],
    });
    render(<App />);

    const card = await screen.findByRole("button", { name: /AI daily/ });
    expect(card.textContent).toContain("Последний запуск не удался");
  });

  it("toggles a report from the dashboard with a PATCH", async () => {
    mockRequest
      .mockResolvedValueOnce(bootstrap)
      .mockResolvedValueOnce({ id: reportSummary.id, enabled: false, next_run_at: null });
    render(<App />);

    const toggle = await screen.findByLabelText("Отчёт «AI daily» включён");
    fireEvent.click(toggle);

    await waitFor(() => expect(mockRequest).toHaveBeenCalledTimes(2));
    const [path, request] = mockRequest.mock.calls[1] as [string, RequestInit];
    expect(path).toBe(`/api/v1/reports/${reportSummary.id}`);
    expect(request.method).toBe("PATCH");
    expect(JSON.parse(String(request.body))).toEqual({ enabled: false });
    await waitFor(() => expect((screen.getByLabelText("Отчёт «AI daily» включён") as HTMLInputElement).checked).toBe(false));
  });

  it("opens a report directly from the bot deep link", async () => {
    window.history.replaceState(null, "", `/?report=${reportSummary.id}`);
    mockRequest
      .mockResolvedValueOnce(bootstrap)
      .mockResolvedValueOnce(report);
    render(<App />);

    await screen.findByRole("heading", { name: "Настройка отчёта" });
    expect(mockRequest.mock.calls[1][0]).toBe(`/api/v1/reports/${reportSummary.id}`);
  });
});
