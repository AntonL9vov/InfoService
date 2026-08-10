import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ApiError } from "../../api";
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
  categories: ["AI"],
  exclusions: ["Реклама"],
  custom_instruction: "Предпочитать первоисточники",
  schedule_kind: "daily",
  schedule_value: "09:00",
  timezone: "Europe/Moscow",
  next_run_at: "2026-08-11T06:00:00Z",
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
});
