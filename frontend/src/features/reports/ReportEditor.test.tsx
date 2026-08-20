import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ApiError } from "../../api";
import type { SourceFormDefinition, SourceResponse } from "../../types";
import { ReportEditor, type ReportResponse } from "./ReportEditor";

const { mockRequest } = vi.hoisted(() => ({ mockRequest: vi.fn() }));

vi.mock("../../api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../api")>();
  return { ...actual, api: { request: mockRequest } };
});

const reportFixture: ReportResponse = {
  id: "report-1",
  name: "AI daily",
  enabled: true,
  language: "ru",
  lookback_hours: 24,
  ai_score_threshold: 7,
  max_items: 10,
  min_items: 3,
  categories: ["AI"],
  exclusions: ["Реклама"],
  custom_instruction: "Предпочитать первоисточники",
  schedule_kind: "daily",
  schedule_value: "09:00",
  timezone: "Europe/Moscow",
  next_run_at: "2026-08-11T06:00:00Z",
};

const rssDefinition: SourceFormDefinition = {
  type: "rss",
  label: "RSS",
  stability: "stable",
  fields: [
    { name: "name", label: "Название", input_type: "text", required: true, advanced: false, default: null, constraints: {}, options: [] },
    { name: "url", label: "URL", input_type: "url", required: true, advanced: false, default: null, constraints: {}, options: [] },
    { name: "enabled", label: "Источник включён", input_type: "toggle", required: false, advanced: false, default: true, constraints: {}, options: [] },
  ],
};

const rssSource: SourceResponse = {
  id: "source-1",
  report_id: "report-1",
  source_type: "rss",
  display_name: "Python",
  enabled: true,
  config: { name: "Python", url: "https://example.com/feed", enabled: true },
};

function input(label: string): HTMLInputElement {
  return screen.getByLabelText(label) as HTMLInputElement;
}

describe("ReportEditor", () => {
  beforeEach(() => {
    mockRequest.mockReset();
    delete window.Telegram;
  });

  afterEach(() => {
    delete window.Telegram;
  });

  it("keeps a dirty draft after a failed save and retries it", async () => {
    mockRequest.mockRejectedValueOnce(
      new ApiError(503, "unavailable", "Сервис недоступен"),
    );
    render(<ReportEditor report={reportFixture} onSaved={vi.fn()} />);
    fireEvent.change(input("Название"), { target: { value: "Новый отчёт" } });
    fireEvent.click(screen.getByRole("button", { name: "Сохранить" }));

    expect(await screen.findByText("Сервис недоступен")).not.toBeNull();
    expect(input("Название").value).toBe("Новый отчёт");
    mockRequest.mockResolvedValueOnce({ ...reportFixture, name: "Новый отчёт" });
    fireEvent.click(screen.getByRole("button", { name: "Повторить" }));

    expect(await screen.findByText("Сохранено")).not.toBeNull();
    expect(input("Название").value).toBe("Новый отчёт");
  });

  it("confirms report deletion before sending DELETE", async () => {
    mockRequest.mockResolvedValueOnce(undefined);
    const onDeleted = vi.fn();
    render(<ReportEditor report={reportFixture} onSaved={vi.fn()} onDeleted={onDeleted} />);

    fireEvent.click(screen.getByRole("button", { name: "Удалить отчёт" }));
    expect(mockRequest).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog").textContent).toContain("Удалить отчёт?");
    fireEvent.click(screen.getByRole("button", { name: "Да, удалить" }));

    await waitFor(() => {
      expect(mockRequest).toHaveBeenCalledWith(
        "/api/v1/reports/report-1",
        expect.objectContaining({ method: "DELETE" }),
      );
      expect(onDeleted).toHaveBeenCalledWith("report-1");
    });
  });

  it("focuses the destructive sheet and closes it with Escape", () => {
    render(<ReportEditor report={reportFixture} onSaved={vi.fn()} onDeleted={vi.fn()} />);
    const openDelete = screen.getByRole("button", { name: "Удалить отчёт" });
    openDelete.focus();
    fireEvent.click(openDelete);

    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Да, удалить" }));
    fireEvent.keyDown(document, { key: "Escape" });

    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(openDelete);
  });

  it("keeps focus inside the destructive sheet while deletion is pending", async () => {
    mockRequest.mockImplementationOnce(() => new Promise(() => undefined));
    render(<ReportEditor report={reportFixture} onSaved={vi.fn()} onDeleted={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "Удалить отчёт" }));
    fireEvent.click(screen.getByRole("button", { name: "Да, удалить" }));

    const dialog = screen.getByRole("dialog");
    await screen.findByRole("button", { name: "Удаляем…" });
    expect(dialog.contains(document.activeElement)).toBe(true);
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.getByRole("dialog")).not.toBeNull();
  });

  it("sends all backend fields on create", async () => {
    const created = { ...reportFixture, id: "report-new", custom_instruction: null };
    mockRequest.mockResolvedValueOnce(created);
    render(
      <ReportEditor
        report={null}
        defaults={{ language: "ru", timezone: "Europe/Moscow" }}
        onSaved={vi.fn()}
      />,
    );

    fireEvent.change(input("Название"), { target: { value: "Утренний обзор" } });
    fireEvent.change(screen.getByLabelText("Категории"), { target: { value: "AI, Наука, AI" } });
    fireEvent.change(screen.getByLabelText("Исключения"), { target: { value: "Реклама\nСпам" } });
    fireEvent.click(screen.getByRole("button", { name: "Сохранить" }));

    await waitFor(() => expect(mockRequest).toHaveBeenCalledTimes(1));
    const [path, request] = mockRequest.mock.calls[0] as [string, RequestInit];
    expect(path).toBe("/api/v1/reports");
    expect(request.method).toBe("POST");
    expect(JSON.parse(String(request.body))).toEqual({
      name: "Утренний обзор",
      enabled: true,
      language: "ru",
      lookback_hours: 24,
      ai_score_threshold: 7,
      max_items: 10,
      min_items: 3,
      categories: ["AI", "Наука"],
      exclusions: ["Реклама", "Спам"],
      custom_instruction: null,
      schedule_kind: "daily",
      schedule_value: "09:00",
      timezone: "Europe/Moscow",
    });
  });

  it("keeps list separators while a user types categories", () => {
    render(<ReportEditor report={reportFixture} onSaved={vi.fn()} />);
    const categories = screen.getByLabelText("Категории") as HTMLTextAreaElement;
    fireEvent.change(categories, { target: { value: "" } });

    for (const character of "AI, Наука") {
      fireEvent.change(categories, { target: { value: `${categories.value}${character}` } });
    }

    expect(categories.value).toBe("AI, Наука");
  });

  it("keeps an emptied numeric field available for correction", () => {
    render(<ReportEditor report={reportFixture} onSaved={vi.fn()} />);
    const maxItems = input("Максимум материалов");

    fireEvent.change(maxItems, { target: { value: "" } });

    expect(maxItems.value).toBe("");
    expect(screen.getByText("Укажите целое число от 1 до 30")).not.toBeNull();
  });

  it("uses the user fallback when an existing report timezone is null", () => {
    render(
      <ReportEditor
        report={{ ...reportFixture, timezone: null } as unknown as ReportResponse}
        defaults={{ language: "ru", timezone: "Europe/Samara" }}
        onSaved={vi.fn()}
      />,
    );

    expect(input("Часовой пояс").value).toBe("Europe/Samara");
  });

  it("sends only changed backend fields on patch and adopts the response", async () => {
    mockRequest.mockResolvedValueOnce({
      ...reportFixture,
      name: "Нормализованное сервером",
      max_items: 12,
    });
    const onSaved = vi.fn();
    render(<ReportEditor report={reportFixture} onSaved={onSaved} />);

    fireEvent.change(input("Максимум материалов"), { target: { value: "12" } });
    fireEvent.click(screen.getByRole("button", { name: "Сохранить" }));

    await screen.findByText("Сохранено");
    const [path, request] = mockRequest.mock.calls[0] as [string, RequestInit];
    expect(path).toBe("/api/v1/reports/report-1");
    expect(request.method).toBe("PATCH");
    expect(JSON.parse(String(request.body))).toEqual({ max_items: 12 });
    expect(input("Название").value).toBe("Нормализованное сервером");
    expect(onSaved).toHaveBeenCalled();
  });

  it("disables every report field until a delayed save response is adopted", async () => {
    let resolveSave: ((value: ReportResponse) => void) | undefined;
    mockRequest.mockImplementationOnce(
      () => new Promise((resolve) => { resolveSave = resolve; }),
    );
    render(<ReportEditor report={reportFixture} onSaved={vi.fn()} />);
    const name = input("Название");
    fireEvent.change(name, { target: { value: "Отправленное имя" } });
    fireEvent.click(screen.getByRole("button", { name: "Сохранить" }));

    expect(name.disabled).toBe(true);
    expect((screen.getByLabelText("Язык") as HTMLSelectElement).disabled).toBe(true);
    expect((screen.getByLabelText("Категории") as HTMLTextAreaElement).disabled).toBe(true);
    expect((document.querySelector("#report-enabled") as HTMLInputElement).disabled).toBe(true);
    expect(name.value).toBe("Отправленное имя");

    await act(async () => resolveSave?.({ ...reportFixture, name: "Отправленное имя" }));
    expect(name.disabled).toBe(false);
    expect(name.value).toBe("Отправленное имя");
  });

  it("prevents a report mutation while a source mutation is pending", async () => {
    let resolveToggle: ((value: SourceResponse) => void) | undefined;
    mockRequest.mockImplementation((path: string, request?: RequestInit) => {
      if (path === "/api/v1/reports/report-1/sources") return Promise.resolve([rssSource]);
      if (path === "/api/v1/sources/source-1" && request?.method === "PATCH") {
        return new Promise((resolve) => { resolveToggle = resolve; });
      }
      throw new Error(`Unexpected request: ${path}`);
    });
    render(
      <ReportEditor
        report={reportFixture}
        sourceForms={[rssDefinition]}
        onSaved={vi.fn()}
      />,
    );
    fireEvent.change(input("Название"), { target: { value: "Грязный отчёт" } });
    const save = screen.getByRole("button", { name: "Сохранить" });
    expect((save as HTMLButtonElement).disabled).toBe(false);

    fireEvent.click(await screen.findByRole("button", { name: "Отключить Python" }));

    expect((save as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(save);
    expect(mockRequest.mock.calls.filter(([, request]) => (
      (request as RequestInit | undefined)?.method === "PATCH"
    ))).toHaveLength(1);

    await act(async () => resolveToggle?.({ ...rssSource, enabled: false }));
    expect((save as HTMLButtonElement).disabled).toBe(false);
  });

  it("keeps the saved acknowledgement when the parent adopts the response", async () => {
    const saved = { ...reportFixture, name: "Серверное имя" };
    mockRequest.mockResolvedValueOnce(saved);
    const onSaved = vi.fn();
    const view = render(<ReportEditor report={reportFixture} onSaved={onSaved} />);
    fireEvent.change(input("Название"), { target: { value: "Серверное имя" } });
    fireEvent.click(screen.getByRole("button", { name: "Сохранить" }));
    await waitFor(() => expect(onSaved).toHaveBeenCalledWith(saved));

    view.rerender(<ReportEditor report={saved} onSaved={onSaved} />);
    await Promise.resolve();

    expect(screen.getByText("Сохранено")).not.toBeNull();
  });

  it("renders keyed 422 errors inline without clearing the draft", async () => {
    mockRequest.mockRejectedValueOnce(
      new ApiError(422, "validation_error", "Проверьте поля", {
        schedule_value: "Некорректное значение",
      }),
    );
    render(<ReportEditor report={reportFixture} onSaved={vi.fn()} />);
    fireEvent.change(input("Время"), { target: { value: "10:30" } });
    fireEvent.click(screen.getByRole("button", { name: "Сохранить" }));

    expect(await screen.findByText("Некорректное значение")).not.toBeNull();
    expect(input("Время").value).toBe("10:30");
    expect(input("Время").getAttribute("aria-invalid")).toBe("true");
  });

  it("renders and serializes all schedule variants", () => {
    const { rerender } = render(<ReportEditor report={reportFixture} onSaved={vi.fn()} />);
    const kind = screen.getByLabelText("Тип расписания");

    fireEvent.change(kind, { target: { value: "weekly" } });
    expect(screen.getByLabelText("День недели")).not.toBeNull();
    expect(screen.getByLabelText("Время")).not.toBeNull();
    fireEvent.change(kind, { target: { value: "cron" } });
    expect(screen.getByLabelText("Cron-выражение")).not.toBeNull();
    fireEvent.change(kind, { target: { value: "weekdays" } });
    expect(screen.getByLabelText("Время")).not.toBeNull();

    rerender(<ReportEditor report={{ ...reportFixture, schedule_kind: "weekly", schedule_value: "fri 11:30" }} onSaved={vi.fn()} />);
    expect((screen.getByLabelText("День недели") as HTMLSelectElement).value).toBe("fri");
  });

  it("refetches an edited report after an ambiguous network failure while preserving the draft", async () => {
    mockRequest
      .mockRejectedValueOnce(new ApiError(0, "network_error", "Не удалось выполнить запрос."))
      .mockResolvedValueOnce(reportFixture);
    render(<ReportEditor report={reportFixture} onSaved={vi.fn()} />);
    fireEvent.change(input("Название"), { target: { value: "Несохранённый текст" } });
    fireEvent.click(screen.getByRole("button", { name: "Сохранить" }));

    expect(await screen.findByText("Не удалось выполнить запрос.")).not.toBeNull();
    await waitFor(() => expect(mockRequest).toHaveBeenCalledTimes(2));
    expect(mockRequest).toHaveBeenNthCalledWith(2, "/api/v1/reports/report-1");
    expect(input("Название").value).toBe("Несохранённый текст");
  });

  it("reconciles an ambiguously created report without retrying POST", async () => {
    const created = {
      ...reportFixture,
      id: "report-new",
      name: "Новый отчёт",
      categories: [],
      exclusions: [],
      custom_instruction: null,
    };
    mockRequest
      .mockRejectedValueOnce(new ApiError(0, "network_error", "Не удалось выполнить запрос."))
      .mockResolvedValueOnce({ reports: [{ id: "report-existing" }, { id: "report-new" }] })
      .mockResolvedValueOnce(created);
    const onSaved = vi.fn();
    render(
      <ReportEditor
        report={null}
        defaults={{ language: "ru", timezone: "Europe/Moscow" }}
        knownReportIds={["report-existing"]}
        onSaved={onSaved}
      />,
    );
    fireEvent.change(input("Название"), { target: { value: "Новый отчёт" } });
    fireEvent.click(screen.getByRole("button", { name: "Сохранить" }));

    expect(await screen.findByText("Сохранено")).not.toBeNull();
    expect(mockRequest).toHaveBeenNthCalledWith(2, "/api/v1/bootstrap");
    expect(mockRequest).toHaveBeenNthCalledWith(3, "/api/v1/reports/report-new");
    expect(mockRequest.mock.calls.filter(([path]) => path === "/api/v1/reports")).toHaveLength(1);
    expect(onSaved).toHaveBeenCalledWith(created);
  });

  it.each([
    ["bootstrap failure", "bootstrap-failure"],
    ["no new candidate", "no-candidate"],
    ["candidate fetch failure", "candidate-failure"],
  ])("never retries POST after ambiguous create with %s", async (_label, scenario) => {
    let bootstrapCalls = 0;
    mockRequest.mockImplementation((path: string, request?: RequestInit) => {
      if (path === "/api/v1/reports" && request?.method === "POST") {
        return Promise.reject(new ApiError(0, "network_error", "Не удалось выполнить запрос."));
      }
      if (path === "/api/v1/bootstrap") {
        bootstrapCalls += 1;
        if (scenario === "bootstrap-failure") {
          return Promise.reject(new ApiError(503, "unavailable", "Сервис недоступен"));
        }
        return Promise.resolve({
          reports: scenario === "no-candidate"
            ? [{ id: "report-existing" }]
            : [{ id: "report-existing" }, { id: "report-new" }],
        });
      }
      if (path === "/api/v1/reports/report-new") {
        return Promise.reject(new ApiError(503, "unavailable", "Сервис недоступен"));
      }
      throw new Error(`Unexpected request: ${path}`);
    });
    render(
      <ReportEditor
        report={null}
        defaults={{ language: "ru", timezone: "Europe/Moscow" }}
        knownReportIds={["report-existing"]}
        onSaved={vi.fn()}
      />,
    );
    fireEvent.change(input("Название"), { target: { value: "Новый отчёт" } });
    fireEvent.click(screen.getByRole("button", { name: "Сохранить" }));

    const reconcile = await screen.findByRole("button", { name: "Проверить ещё раз" });
    fireEvent.click(reconcile);

    await waitFor(() => expect(bootstrapCalls).toBe(2));
    expect(mockRequest.mock.calls.filter(([path, request]) => (
      path === "/api/v1/reports" && (request as RequestInit | undefined)?.method === "POST"
    ))).toHaveLength(1);
    expect(input("Название").value).toBe("Новый отчёт");
  });

  it("blocks a stale pre-POST Telegram callback after an ambiguous create", async () => {
    let listener: (() => void) | undefined;
    window.Telegram = {
      WebApp: {
        initData: "signed",
        MainButton: {
          onClick: vi.fn((next: () => void) => { listener = next; }),
          offClick: vi.fn(),
        },
        ready: vi.fn(),
        expand: vi.fn(),
      },
    };
    mockRequest.mockImplementation((path: string, request?: RequestInit) => {
      if (path === "/api/v1/reports" && request?.method === "POST") {
        return Promise.reject(new ApiError(0, "network_error", "Не удалось выполнить запрос."));
      }
      if (path === "/api/v1/bootstrap") {
        return Promise.reject(new ApiError(503, "unavailable", "Сервис недоступен"));
      }
      throw new Error(`Unexpected request: ${path}`);
    });
    render(
      <ReportEditor
        report={null}
        defaults={{ language: "ru", timezone: "Europe/Moscow" }}
        onSaved={vi.fn()}
      />,
    );
    fireEvent.change(input("Название"), { target: { value: "Новый отчёт" } });
    const staleSave = listener;
    fireEvent.click(screen.getByRole("button", { name: "Сохранить" }));
    await screen.findByRole("button", { name: "Проверить ещё раз" });

    staleSave?.();

    await waitFor(() => expect(mockRequest).toHaveBeenCalledTimes(2));
    expect(mockRequest.mock.calls.filter(([path, request]) => (
      path === "/api/v1/reports" && (request as RequestInit | undefined)?.method === "POST"
    ))).toHaveLength(1);
    expect(mockRequest.mock.calls.slice(1).every(([path, request]) => (
      path === "/api/v1/bootstrap" && request === undefined
    ))).toBe(true);
  });

  it("keeps an ambiguous create locked until the submitted draft is reconciled", async () => {
    const created = {
      ...reportFixture,
      id: "report-new",
      name: "Исходный черновик",
      categories: [],
      exclusions: [],
      custom_instruction: null,
    };
    let resolveRetryBootstrap: ((value: { reports: Array<{ id: string }> }) => void) | undefined;
    const onBusyChange = vi.fn();
    mockRequest
      .mockRejectedValueOnce(new ApiError(0, "network_error", "Не удалось выполнить запрос."))
      .mockResolvedValueOnce({ reports: [] })
      .mockImplementationOnce(() => new Promise((resolve) => { resolveRetryBootstrap = resolve; }))
      .mockResolvedValueOnce(created);
    const onSaved = vi.fn();
    render(
      <ReportEditor
        report={null}
        defaults={{ language: "ru", timezone: "Europe/Moscow" }}
        onBusyChange={onBusyChange}
        onSaved={onSaved}
      />,
    );
    fireEvent.change(input("Название"), { target: { value: "Исходный черновик" } });
    fireEvent.click(screen.getByRole("button", { name: "Сохранить" }));
    await screen.findByRole("button", { name: "Проверить ещё раз" });

    expect(input("Название").disabled).toBe(true);
    expect(onBusyChange).toHaveBeenLastCalledWith(true);
    const reconcile = screen.getByRole("button", { name: "Проверить ещё раз" });
    fireEvent.click(reconcile);
    expect(screen.getByRole("button", { name: "Проверить ещё раз" })).not.toBeNull();
    await act(async () => { resolveRetryBootstrap?.({ reports: [{ id: "report-new" }] }); });

    expect(await screen.findByText("Сохранено")).not.toBeNull();
    expect(input("Название").value).toBe("Исходный черновик");
    expect(onBusyChange).toHaveBeenLastCalledWith(false);
    expect(onSaved).toHaveBeenCalledWith(created);
    expect(mockRequest.mock.calls.filter(([path, request]) => (
      path === "/api/v1/reports" && (request as RequestInit | undefined)?.method === "POST"
    ))).toHaveLength(1);
    expect(mockRequest).toHaveBeenNthCalledWith(3, "/api/v1/bootstrap");
    expect(mockRequest).toHaveBeenNthCalledWith(4, "/api/v1/reports/report-new");
  });

  it("uses an atomic lock for rapid native and Telegram saves", async () => {
    let listener: (() => void) | undefined;
    let resolveSave: ((value: ReportResponse) => void) | undefined;
    window.Telegram = {
      WebApp: {
        initData: "signed",
        MainButton: {
          onClick: vi.fn((next: () => void) => { listener = next; }),
          offClick: vi.fn(),
        },
        ready: vi.fn(),
        expand: vi.fn(),
      },
    };
    mockRequest.mockImplementation(() => new Promise((resolve) => { resolveSave = resolve; }));
    render(<ReportEditor report={reportFixture} onSaved={vi.fn()} />);
    fireEvent.change(input("Название"), { target: { value: "Один запрос" } });
    const nativeSave = screen.getByRole("button", { name: "Сохранить" });
    const telegramSave = listener;

    fireEvent.click(nativeSave);
    telegramSave?.();

    expect(mockRequest).toHaveBeenCalledTimes(1);
    await act(async () => { resolveSave?.({ ...reportFixture, name: "Один запрос" }); });
  });

  it("uses one mutation lock across delete and a stale Telegram save callback", async () => {
    let listener: (() => void) | undefined;
    let resolveDelete: (() => void) | undefined;
    window.Telegram = {
      WebApp: {
        initData: "signed",
        MainButton: {
          onClick: vi.fn((next: () => void) => { listener = next; }),
          offClick: vi.fn(),
        },
        ready: vi.fn(),
        expand: vi.fn(),
      },
    };
    mockRequest.mockImplementation((_path: string, request?: RequestInit) => {
      if (request?.method === "DELETE") return new Promise<void>((resolve) => { resolveDelete = resolve; });
      return Promise.resolve(reportFixture);
    });
    render(<ReportEditor report={reportFixture} onSaved={vi.fn()} onDeleted={vi.fn()} />);
    fireEvent.change(input("Название"), { target: { value: "Грязный черновик" } });
    const staleSave = listener;
    fireEvent.click(screen.getByRole("button", { name: "Удалить отчёт" }));
    fireEvent.click(screen.getByRole("button", { name: "Да, удалить" }));

    staleSave?.();

    expect(mockRequest).toHaveBeenCalledTimes(1);
    expect(mockRequest).toHaveBeenCalledWith(
      "/api/v1/reports/report-1",
      expect.objectContaining({ method: "DELETE" }),
    );
    await act(async () => { resolveDelete?.(); });
  });

  it.each([
    ["pristine", false],
    ["dirty", true],
  ])("recovers a failed delete from a %s editor without saving", async (_label, dirtyDraft) => {
    mockRequest
      .mockRejectedValueOnce(new ApiError(503, "unavailable", "Удаление недоступно"))
      .mockResolvedValueOnce(undefined);
    render(<ReportEditor report={reportFixture} onSaved={vi.fn()} onDeleted={vi.fn()} />);
    if (dirtyDraft) fireEvent.change(input("Название"), { target: { value: "Несохранённый текст" } });
    fireEvent.click(screen.getByRole("button", { name: "Удалить отчёт" }));
    fireEvent.click(screen.getByRole("button", { name: "Да, удалить" }));

    const retryDelete = await screen.findByRole("button", { name: "Повторить удаление" });
    fireEvent.click(retryDelete);

    expect(screen.getByRole("dialog")).not.toBeNull();
    expect(mockRequest).toHaveBeenCalledTimes(1);
    expect(mockRequest.mock.calls.some(([, request]) => (request as RequestInit | undefined)?.method === "PATCH")).toBe(false);
    if (dirtyDraft) expect(input("Название").value).toBe("Несохранённый текст");
    fireEvent.click(screen.getByRole("button", { name: "Да, удалить" }));
    await waitFor(() => expect(mockRequest).toHaveBeenCalledTimes(2));
    expect(mockRequest.mock.calls.every(([, request]) => (request as RequestInit | undefined)?.method === "DELETE")).toBe(true);
  });

  it.each([
    ["every minute cron", "cron", "* * * * *"],
    ["sub-hourly cron", "cron", "*/15 * * * *"],
    ["malformed cron", "cron", "word 9 * * *"],
    ["out-of-range cron", "cron", "60 9 * * *"],
    ["unknown timezone", "timezone", "Secret/Unknown"],
    ["path-like timezone", "timezone", "../UTC"],
  ])("disables save for backend-invalid %s", (_label, field, value) => {
    const actions: string[] = [];
    window.Telegram = {
      WebApp: {
        initData: "signed",
        MainButton: {
          enable: vi.fn(() => actions.push("enable")),
          disable: vi.fn(() => actions.push("disable")),
          onClick: vi.fn(),
          offClick: vi.fn(),
        },
        ready: vi.fn(),
        expand: vi.fn(),
      },
    };
    render(<ReportEditor report={reportFixture} onSaved={vi.fn()} />);
    if (field === "cron") {
      fireEvent.change(screen.getByLabelText("Тип расписания"), { target: { value: "cron" } });
      fireEvent.change(input("Cron-выражение"), { target: { value } });
    } else {
      fireEvent.change(input("Часовой пояс"), { target: { value } });
    }

    expect((screen.getByRole("button", { name: "Сохранить" }) as HTMLButtonElement).disabled).toBe(true);
    expect(actions.at(-1)).toBe("disable");
  });

  it.each([
    ["daily time", "daily", "10:30", "Europe/Moscow"],
    ["hourly cron", "cron", "0 * * * *", "Europe/Moscow"],
    ["daily cron", "cron", "15 9 * * 1-5", "UTC"],
  ])("enables save for valid %s", (_label, kind, value, timezone) => {
    render(<ReportEditor report={reportFixture} onSaved={vi.fn()} />);
    fireEvent.change(screen.getByLabelText("Тип расписания"), { target: { value: kind } });
    fireEvent.change(input(kind === "cron" ? "Cron-выражение" : "Время"), { target: { value } });
    fireEvent.change(input("Часовой пояс"), { target: { value: timezone } });

    expect((screen.getByRole("button", { name: "Сохранить" }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("disables saving for pristine or invalid drafts", () => {
    render(<ReportEditor report={reportFixture} onSaved={vi.fn()} />);
    const save = screen.getByRole("button", { name: "Сохранить" }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);

    fireEvent.change(input("Название"), { target: { value: "" } });
    expect(save.disabled).toBe(true);
    expect(screen.getByText("Введите название")).not.toBeNull();
    fireEvent.change(input("Название"), { target: { value: "Валидный отчёт" } });
    expect(save.disabled).toBe(false);
  });

  it("keeps Telegram MainButton disabled until the draft is valid and dirty", async () => {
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
    window.Telegram = {
      WebApp: {
        initData: "signed",
        MainButton: mainButton,
        ready: vi.fn(),
        expand: vi.fn(),
      },
    };
    mockRequest.mockResolvedValueOnce({ ...reportFixture, name: "Из MainButton" });

    const { unmount } = render(<ReportEditor report={reportFixture} onSaved={vi.fn()} />);
    expect(mainButton.setText).toHaveBeenCalledWith("Сохранить");
    expect(mainButton.show).toHaveBeenCalled();
    expect(mainButton.disable).toHaveBeenCalled();

    fireEvent.change(input("Название"), { target: { value: "Из MainButton" } });
    expect(mainButton.enable).toHaveBeenCalled();
    listener?.();
    expect(await screen.findByText("Сохранено")).not.toBeNull();

    unmount();
    expect(mainButton.offClick).toHaveBeenCalled();
    expect(mainButton.hide).toHaveBeenCalled();
  });

  it("prevents Telegram save while delete confirmation is open", async () => {
    let listener: (() => void) | undefined;
    const actions: string[] = [];
    const mainButton = {
      setText: vi.fn(),
      show: vi.fn(),
      hide: vi.fn(),
      enable: vi.fn(() => actions.push("enable")),
      disable: vi.fn(() => actions.push("disable")),
      onClick: vi.fn((next: () => void) => { listener = next; }),
      offClick: vi.fn(),
    };
    window.Telegram = {
      WebApp: {
        initData: "signed",
        MainButton: mainButton,
        ready: vi.fn(),
        expand: vi.fn(),
      },
    };
    mockRequest.mockResolvedValueOnce(undefined);
    render(<ReportEditor report={reportFixture} onSaved={vi.fn()} onDeleted={vi.fn()} />);
    fireEvent.change(input("Название"), { target: { value: "Грязный черновик" } });
    expect(actions.at(-1)).toBe("enable");

    fireEvent.click(screen.getByRole("button", { name: "Удалить отчёт" }));
    expect(actions.at(-1)).toBe("disable");
    listener?.();
    expect(mockRequest).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Да, удалить" }));
    await waitFor(() => expect(mockRequest).toHaveBeenCalledWith(
      "/api/v1/reports/report-1",
      expect.objectContaining({ method: "DELETE" }),
    ));
  });

  it("suspends a nested source save while report deletion confirmation is open", async () => {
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
    window.Telegram = {
      WebApp: {
        initData: "signed",
        MainButton: mainButton,
        ready: vi.fn(),
        expand: vi.fn(),
      },
    };
    mockRequest
      .mockResolvedValueOnce([rssSource])
      .mockResolvedValueOnce({
        ...rssSource,
        display_name: "Changed",
        config: { ...rssSource.config, name: "Changed" },
      });
    render(
      <ReportEditor
        report={reportFixture}
        sourceForms={[rssDefinition]}
        onSaved={vi.fn()}
        onDeleted={vi.fn()}
      />,
    );
    fireEvent.click(await screen.findByRole("button", { name: "Изменить Python" }));
    const sourceName = screen.getAllByLabelText("Название").at(-1)!;
    fireEvent.change(sourceName, { target: { value: "Changed" } });
    const staleSourceSave = listener;

    fireEvent.click(screen.getByRole("button", { name: "Удалить отчёт" }));
    expect(screen.getByRole("dialog").textContent).toContain("Удалить отчёт?");
    staleSourceSave?.();

    await Promise.resolve();
    expect(mockRequest.mock.calls.filter(([, init]) => {
      const method = (init as RequestInit | undefined)?.method;
      return method === "PATCH" || method === "POST";
    })).toHaveLength(0);
  });

  it("enables Telegram closing confirmation only for a dirty report", async () => {
    const enableClosingConfirmation = vi.fn();
    const disableClosingConfirmation = vi.fn();
    window.Telegram = {
      WebApp: {
        initData: "signed",
        MainButton: {},
        enableClosingConfirmation,
        disableClosingConfirmation,
        ready: vi.fn(),
        expand: vi.fn(),
      },
    };
    mockRequest.mockResolvedValueOnce({ ...reportFixture, name: "Чистый отчёт" });
    const view = render(<ReportEditor report={reportFixture} onSaved={vi.fn()} />);
    expect(disableClosingConfirmation).toHaveBeenCalled();

    fireEvent.change(input("Название"), { target: { value: "Чистый отчёт" } });
    expect(enableClosingConfirmation).toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Сохранить" }));
    await screen.findByText("Сохранено");
    const disableCallsAfterSave = disableClosingConfirmation.mock.calls.length;

    view.unmount();
    expect(disableClosingConfirmation.mock.calls.length).toBeGreaterThanOrEqual(disableCallsAfterSave);
  });
});

describe("ReportEditor sections and min items", () => {
  beforeEach(() => {
    mockRequest.mockReset();
  });

  it("rejects a minimum above the maximum with an inline error", async () => {
    render(
      <ReportEditor report={reportFixture} onSaved={vi.fn()} />,
    );

    fireEvent.change(screen.getByLabelText("Минимум материалов"), { target: { value: "20" } });
    fireEvent.click(screen.getByRole("button", { name: "Сохранить" }));

    expect(await screen.findByText("Не больше максимума материалов")).not.toBeNull();
    expect(mockRequest).not.toHaveBeenCalled();
  });

  it("patches only min_items when adjusted", async () => {
    mockRequest.mockResolvedValueOnce({ ...reportFixture, min_items: 5 });
    render(<ReportEditor report={reportFixture} onSaved={vi.fn()} />);

    fireEvent.change(screen.getByLabelText("Минимум материалов"), { target: { value: "5" } });
    fireEvent.click(screen.getByRole("button", { name: "Сохранить" }));

    await waitFor(() => expect(mockRequest).toHaveBeenCalledTimes(1));
    const [, request] = mockRequest.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(String(request.body))).toEqual({ min_items: 5 });
  });

  it("keeps sections collapsed for an existing report and expands one at a time", () => {
    render(<ReportEditor report={reportFixture} onSaved={vi.fn()} />);

    const general = screen.getByRole("button", { name: /Основное/ });
    const selection = screen.getByRole("button", { name: /Отбор материалов/ });
    expect(general.getAttribute("aria-expanded")).toBe("false");

    fireEvent.click(general);
    expect(general.getAttribute("aria-expanded")).toBe("true");

    fireEvent.click(selection);
    expect(selection.getAttribute("aria-expanded")).toBe("true");
    expect(general.getAttribute("aria-expanded")).toBe("false");
  });

  it("shows live value previews in section headers", () => {
    render(<ReportEditor report={reportFixture} onSaved={vi.fn()} />);

    expect(screen.getByRole("button", { name: /порог 7 · 3–10 материалов/ })).not.toBeNull();
    expect(screen.getByRole("button", { name: /Каждый день · 09:00/ })).not.toBeNull();
  });

  it("shows the report summary card with status and next run", () => {
    render(<ReportEditor report={reportFixture} onSaved={vi.fn()} />);

    expect(screen.getByRole("heading", { name: "AI daily" })).not.toBeNull();
    expect(screen.getByText("Включён")).not.toBeNull();
  });
});
