import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ApiError } from "../../api";
import type { SourceFormDefinition, SourceResponse } from "../../types";
import { SourceList } from "./SourceList";

const { mockRequest } = vi.hoisted(() => ({ mockRequest: vi.fn() }));

vi.mock("../../api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../api")>();
  return { ...actual, api: { request: mockRequest } };
});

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

const hackerNewsDefinition: SourceFormDefinition = {
  type: "hackernews",
  label: "Hacker News",
  stability: "stable",
  fields: [
    { name: "enabled", label: "Hacker News включён", input_type: "toggle", required: false, advanced: false, default: true, constraints: {}, options: [] },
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

describe("SourceList", () => {
  beforeEach(() => {
    mockRequest.mockReset();
  });

  it("confirms deletion and updates the owned list", async () => {
    mockRequest.mockResolvedValueOnce(undefined);
    render(<SourceList reportId="report-1" definitions={[rssDefinition]} initialSources={[rssSource]} />);

    fireEvent.click(screen.getByRole("button", { name: "Удалить Python" }));
    expect(mockRequest).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Да, удалить" }));

    await waitFor(() => {
      expect(mockRequest).toHaveBeenCalledWith(
        "/api/v1/sources/source-1",
        expect.objectContaining({ method: "DELETE" }),
      );
      expect(screen.queryByText("Python")).toBeNull();
    });
  });

  it("toggles with one enabled value and adopts the server response", async () => {
    mockRequest.mockResolvedValueOnce({
      ...rssSource,
      display_name: "Python normalized",
      enabled: false,
      config: { ...rssSource.config, name: "Python normalized", enabled: false },
    });
    render(<SourceList reportId="report-1" definitions={[rssDefinition]} initialSources={[rssSource]} />);

    fireEvent.click(screen.getByRole("button", { name: "Отключить Python" }));

    await waitFor(() => {
      const [path, init] = mockRequest.mock.calls[0] as [string, RequestInit];
      expect(path).toBe("/api/v1/sources/source-1");
      expect(JSON.parse(String(init.body))).toEqual({
        source_type: "rss",
        enabled: false,
        config: { name: "Python", url: "https://example.com/feed", enabled: false },
      });
      expect(screen.getByText("Python normalized")).not.toBeNull();
      expect(screen.getByText("Выключен")).not.toBeNull();
    });
  });

  it("serializes mutations across different sources before full-list reconciliation", async () => {
    const secondSource = {
      ...rssSource,
      id: "source-2",
      display_name: "Security",
      config: { ...rssSource.config, name: "Security" },
    };
    let rejectFirst: ((error: unknown) => void) | undefined;
    mockRequest
      .mockImplementationOnce(() => new Promise((_resolve, reject) => { rejectFirst = reject; }))
      .mockResolvedValueOnce([
        { ...rssSource, enabled: false, config: { ...rssSource.config, enabled: false } },
        secondSource,
      ]);
    render(
      <SourceList
        reportId="report-1"
        definitions={[rssDefinition]}
        initialSources={[rssSource, secondSource]}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Отключить Python" }));
    fireEvent.click(screen.getByRole("button", { name: "Отключить Security" }));
    expect(mockRequest).toHaveBeenCalledTimes(1);

    await act(async () => rejectFirst?.(new ApiError(0, "network_error", "offline")));
    await waitFor(() => expect(mockRequest).toHaveBeenCalledTimes(2));
    expect(mockRequest).toHaveBeenNthCalledWith(2, "/api/v1/reports/report-1/sources");
  });

  it("publishes the authoritative source count after mutations", async () => {
    const onCountChange = vi.fn();
    mockRequest.mockResolvedValueOnce(undefined);
    render(
      <SourceList
        reportId="report-1"
        definitions={[rssDefinition]}
        initialSources={[rssSource]}
        onCountChange={onCountChange}
      />,
    );
    await waitFor(() => expect(onCountChange).toHaveBeenLastCalledWith(1));

    fireEvent.click(screen.getByRole("button", { name: "Удалить Python" }));
    fireEvent.click(screen.getByRole("button", { name: "Да, удалить" }));

    await waitFor(() => expect(onCountChange).toHaveBeenLastCalledWith(0));
  });

  it("reconciles a lost toggle response without showing a false failure", async () => {
    const disabled = { ...rssSource, enabled: false, config: { ...rssSource.config, enabled: false } };
    mockRequest
      .mockRejectedValueOnce(new ApiError(0, "network_error", "Не удалось выполнить запрос."))
      .mockResolvedValueOnce([disabled]);
    render(<SourceList reportId="report-1" definitions={[rssDefinition]} initialSources={[rssSource]} />);

    fireEvent.click(screen.getByRole("button", { name: "Отключить Python" }));

    expect(await screen.findByText("Выключен")).not.toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(mockRequest).toHaveBeenNthCalledWith(2, "/api/v1/reports/report-1/sources");
  });

  it("loads sources from the report endpoint and retries a failed load", async () => {
    mockRequest
      .mockRejectedValueOnce(new ApiError(503, "unavailable", "Сервис недоступен"))
      .mockResolvedValueOnce([rssSource]);
    render(<SourceList reportId="report-1" definitions={[rssDefinition]} />);

    expect(await screen.findByText("Сервис недоступен")).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Повторить" }));

    expect(await screen.findByText("Python")).not.toBeNull();
    expect(mockRequest).toHaveBeenNthCalledWith(1, "/api/v1/reports/report-1/sources");
    expect(mockRequest).toHaveBeenNthCalledWith(2, "/api/v1/reports/report-1/sources");
  });

  it("disables creation until the initial owned list finishes loading", async () => {
    let resolveLoad: ((sources: SourceResponse[]) => void) | undefined;
    mockRequest.mockImplementationOnce(() => new Promise((resolve) => { resolveLoad = resolve; }));
    render(<SourceList reportId="report-1" definitions={[rssDefinition]} />);

    const add = screen.getByRole("button", { name: "Добавить источник" }) as HTMLButtonElement;
    expect(add.disabled).toBe(true);
    fireEvent.click(add);
    expect(screen.queryByLabelText("Тип источника")).toBeNull();

    resolveLoad?.([]);
    await waitFor(() => expect(add.disabled).toBe(false));
  });

  it("keeps creation unavailable after load failure until retry succeeds", async () => {
    mockRequest
      .mockRejectedValueOnce(new ApiError(503, "unavailable", "Сервис недоступен"))
      .mockResolvedValueOnce([]);
    render(<SourceList reportId="report-1" definitions={[rssDefinition]} />);

    expect(await screen.findByText("Сервис недоступен")).not.toBeNull();
    const add = screen.getByRole("button", { name: "Добавить источник" }) as HTMLButtonElement;
    expect(add.disabled).toBe(true);
    fireEvent.click(add);
    expect(screen.queryByLabelText("Тип источника")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Повторить" }));
    await waitFor(() => expect(add.disabled).toBe(false));
  });

  it("adopts the owned list under React StrictMode", async () => {
    mockRequest.mockResolvedValue([rssSource]);

    render(
      <SourceList reportId="report-1" definitions={[rssDefinition]} />,
      { reactStrictMode: true },
    );

    expect(await screen.findByText("Python")).not.toBeNull();
  });

  it("creates and edits sources with the shared metadata editor", async () => {
    const created = { ...rssSource, id: "source-2", display_name: "Новости" };
    const edited = { ...created, display_name: "Новости недели", config: { ...created.config, name: "Новости недели" } };
    mockRequest.mockResolvedValueOnce(created).mockResolvedValueOnce(edited);
    render(<SourceList reportId="report-1" definitions={[rssDefinition]} initialSources={[]} />);

    fireEvent.click(screen.getByRole("button", { name: "Добавить источник" }));
    expect((screen.getByLabelText("Тип источника") as HTMLSelectElement).value).toBe("rss");
    fireEvent.change(screen.getByLabelText("Название"), { target: { value: "Новости" } });
    fireEvent.change(screen.getByLabelText("URL"), { target: { value: "https://example.com/news" } });
    fireEvent.click(screen.getByRole("button", { name: "Сохранить" }));

    expect(await screen.findByText("Новости")).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Изменить Новости" }));
    fireEvent.change(screen.getByLabelText("Название"), { target: { value: "Новости недели" } });
    fireEvent.click(screen.getByRole("button", { name: "Сохранить" }));

    expect(await screen.findByText("Новости недели")).not.toBeNull();
  });

  it("locks source type across dirty, pending, and uncertain create states", async () => {
    let rejectCreate: ((error: unknown) => void) | undefined;
    mockRequest
      .mockImplementationOnce(() => new Promise((_resolve, reject) => { rejectCreate = reject; }))
      .mockResolvedValueOnce([]);
    render(
      <SourceList
        reportId="report-1"
        definitions={[rssDefinition, hackerNewsDefinition]}
        initialSources={[]}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Добавить источник" }));
    const selector = screen.getByLabelText("Тип источника") as HTMLSelectElement;
    fireEvent.change(screen.getByLabelText("Название"), { target: { value: "Python" } });
    fireEvent.change(screen.getByLabelText("URL"), { target: { value: "https://example.com/feed" } });

    expect(selector.disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Сохранить" }));
    expect(selector.disabled).toBe(true);
    fireEvent.change(selector, { target: { value: "hackernews" } });
    expect(selector.value).toBe("rss");
    expect(screen.getByLabelText("Название")).not.toBeNull();

    rejectCreate?.(new ApiError(0, "network_error", "Не удалось выполнить запрос."));
    expect(await screen.findByText(/Создание могло завершиться/)).not.toBeNull();
    expect(selector.disabled).toBe(true);
    fireEvent.change(selector, { target: { value: "hackernews" } });

    expect(selector.value).toBe("rss");
    expect(screen.getByLabelText("Название")).not.toBeNull();
    expect(mockRequest.mock.calls.filter(([, init]) => (init as RequestInit | undefined)?.method === "POST")).toHaveLength(1);
  });

  it("keeps the source after failed deletion and requires a new confirmation to retry", async () => {
    mockRequest.mockRejectedValueOnce(new ApiError(503, "unavailable", "Сервис недоступен"));
    render(<SourceList reportId="report-1" definitions={[rssDefinition]} initialSources={[rssSource]} />);
    fireEvent.click(screen.getByRole("button", { name: "Удалить Python" }));
    fireEvent.click(screen.getByRole("button", { name: "Да, удалить" }));

    expect(await screen.findByText("Сервис недоступен")).not.toBeNull();
    expect(screen.getByText("Python")).not.toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Повторить удаление" }));
    expect(screen.getByRole("dialog")).not.toBeNull();
  });
});
