import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ApiError } from "../../api";
import type { SourceFormDefinition, SourceResponse } from "../../types";
import { SourceEditor } from "./SourceEditor";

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
    { name: "name", label: "Название", input_type: "text", required: true, advanced: false, default: null, constraints: { min_length: 1, max_length: 255 }, options: [] },
    { name: "url", label: "URL", input_type: "url", required: true, advanced: false, default: null, constraints: {}, options: [] },
    { name: "enabled", label: "Источник включён", input_type: "toggle", required: false, advanced: false, default: true, constraints: {}, options: [] },
    { name: "category", label: "Категория", input_type: "text", required: false, advanced: true, default: null, constraints: { max_length: 255 }, options: [] },
  ],
};

const githubDefinition: SourceFormDefinition = {
  type: "github",
  label: "GitHub",
  stability: "stable",
  fields: [
    {
      name: "type",
      label: "Что отслеживать",
      input_type: "select",
      required: true,
      advanced: false,
      default: null,
      constraints: {},
      options: [
        { value: "repo_releases", label: "Релизы репозитория" },
        { value: "user_events", label: "События пользователя" },
      ],
    },
    { name: "username", label: "Пользователь", input_type: "text", required: false, advanced: false, default: null, constraints: {}, options: [] },
    { name: "owner", label: "Владелец", input_type: "text", required: false, advanced: false, default: null, constraints: {}, options: [] },
    { name: "repo", label: "Репозиторий", input_type: "text", required: false, advanced: false, default: null, constraints: {}, options: [] },
    { name: "enabled", label: "Источник включён", input_type: "toggle", required: false, advanced: false, default: true, constraints: {}, options: [] },
    { name: "category", label: "Категория", input_type: "text", required: false, advanced: true, default: null, constraints: {}, options: [] },
  ],
};

const twitterDefinition: SourceFormDefinition = {
  type: "twitter",
  label: "Twitter / X",
  stability: "optional",
  fields: [
    { name: "users", label: "Пользователи", input_type: "string_list", required: true, advanced: false, default: [], constraints: { min_length: 1 }, options: [] },
    { name: "enabled", label: "Источник включён", input_type: "toggle", required: false, advanced: false, default: true, constraints: {}, options: [] },
    { name: "mode", label: "Режим", input_type: "select", required: false, advanced: true, default: "apify", constraints: {}, options: [{ value: "apify", label: "Apify" }] },
    { name: "fetch_limit", label: "Количество", input_type: "number", required: false, advanced: false, default: 10, constraints: { min: 1, max: 100 }, options: [] },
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

describe("SourceEditor", () => {
  beforeEach(() => {
    mockRequest.mockReset();
  });

  it.each([rssDefinition, githubDefinition, twitterDefinition])(
    "renders metadata fields and keeps advanced fields collapsed for $type",
    (definition) => {
      render(<SourceEditor definition={definition} reportId="report-1" onSaved={vi.fn()} />);

      for (const field of definition.fields.filter((item) => item.required && !item.advanced)) {
        expect(screen.getByLabelText(field.label)).not.toBeNull();
      }
      for (const field of definition.fields.filter((item) => item.advanced)) {
        expect(screen.queryByLabelText(field.label)).toBeNull();
      }

      fireEvent.click(screen.getByRole("button", { name: "Расширенные настройки" }));
      for (const field of definition.fields.filter((item) => item.advanced)) {
        expect(screen.getByLabelText(field.label)).not.toBeNull();
      }
    },
  );

  it("switches GitHub target fields between repository and user modes", () => {
    render(<SourceEditor definition={githubDefinition} reportId="report-1" onSaved={vi.fn()} />);

    expect(screen.getByLabelText("Репозиторий")).not.toBeNull();
    expect(screen.queryByLabelText("Пользователь")).toBeNull();
    fireEvent.change(screen.getByLabelText("Что отслеживать"), { target: { value: "user_events" } });

    expect(screen.getByLabelText("Пользователь")).not.toBeNull();
    expect(screen.queryByLabelText("Репозиторий")).toBeNull();
    expect(screen.queryByLabelText("Владелец")).toBeNull();
  });

  it("converts string_list inputs to trimmed unique arrays and sends one consistent enabled value", async () => {
    const saved: SourceResponse = {
      id: "source-twitter",
      report_id: "report-1",
      source_type: "twitter",
      display_name: "@alice",
      enabled: true,
      config: { users: ["alice", "bob"], enabled: true, mode: "apify", fetch_limit: 10 },
    };
    mockRequest.mockResolvedValueOnce(saved);
    render(<SourceEditor definition={twitterDefinition} reportId="report-1" onSaved={vi.fn()} />);

    fireEvent.change(screen.getByLabelText("Пользователи"), { target: { value: " alice, bob\nalice " } });
    fireEvent.click(screen.getByRole("button", { name: "Сохранить" }));

    await waitFor(() => {
      const [path, init] = mockRequest.mock.calls[0] as [string, RequestInit];
      expect(path).toBe("/api/v1/reports/report-1/sources");
      expect(init.method).toBe("POST");
      expect(JSON.parse(String(init.body))).toEqual({
        source_type: "twitter",
        enabled: true,
        config: { users: ["alice", "bob"], enabled: true, mode: "apify", fetch_limit: 10 },
      });
    });
  });

  it("keeps values and renders backend field errors after a failed save", async () => {
    mockRequest.mockRejectedValueOnce(
      new ApiError(422, "validation_error", "Проверьте поля", { url: "Недоступный URL" }),
    );
    render(<SourceEditor definition={rssDefinition} reportId="report-1" onSaved={vi.fn()} />);
    fireEvent.change(screen.getByLabelText("Название"), { target: { value: "Локальная лента" } });
    fireEvent.change(screen.getByLabelText("URL"), { target: { value: "http://127.0.0.1/feed" } });
    fireEvent.click(screen.getByRole("button", { name: "Сохранить" }));

    expect(await screen.findByText("Недоступный URL")).not.toBeNull();
    expect((screen.getByLabelText("URL") as HTMLInputElement).value).toBe("http://127.0.0.1/feed");
    expect(screen.getByRole("button", { name: "Повторить" })).not.toBeNull();
  });

  it("edits through the source endpoint without sending client-controlled relationships", async () => {
    const saved = {
      ...rssSource,
      display_name: "Python Weekly",
      enabled: false,
      config: { name: "Python Weekly", url: rssSource.config.url, enabled: false },
    };
    mockRequest.mockResolvedValueOnce(saved);
    render(<SourceEditor definition={rssDefinition} reportId="report-1" source={rssSource} onSaved={vi.fn()} />);

    fireEvent.change(screen.getByLabelText("Название"), { target: { value: " Python Weekly " } });
    fireEvent.click(screen.getByLabelText("Источник включён"));
    fireEvent.click(screen.getByRole("button", { name: "Сохранить" }));

    await waitFor(() => {
      const [path, init] = mockRequest.mock.calls[0] as [string, RequestInit];
      const body = JSON.parse(String(init.body)) as Record<string, unknown>;
      expect(path).toBe("/api/v1/sources/source-1");
      expect(init.method).toBe("PATCH");
      expect(body).toEqual({
        source_type: "rss",
        enabled: false,
        config: { name: "Python Weekly", url: "https://example.com/feed", enabled: false },
      });
      expect(body).not.toHaveProperty("report_id");
      expect(body).not.toHaveProperty("display_name");
      expect(body).not.toHaveProperty("owner");
    });
  });

  it("pins source_type to the existing source during update", async () => {
    mockRequest.mockResolvedValueOnce(rssSource);
    render(
      <SourceEditor
        definition={{ ...rssDefinition, type: "wrong-family" }}
        reportId="report-1"
        source={rssSource}
        onSaved={vi.fn()}
      />,
    );
    fireEvent.change(screen.getByLabelText("Название"), { target: { value: "Python updated" } });
    fireEvent.click(screen.getByRole("button", { name: "Сохранить" }));

    await waitFor(() => {
      const body = JSON.parse(String((mockRequest.mock.calls[0]?.[1] as RequestInit).body));
      expect(body.source_type).toBe("rss");
    });
  });

  it("blocks duplicate saves while the first request is pending", () => {
    mockRequest.mockImplementationOnce(() => new Promise(() => undefined));
    render(<SourceEditor definition={rssDefinition} reportId="report-1" onSaved={vi.fn()} />);
    fireEvent.change(screen.getByLabelText("Название"), { target: { value: "Python" } });
    fireEvent.change(screen.getByLabelText("URL"), { target: { value: "https://example.com/feed" } });

    const save = screen.getByRole("button", { name: "Сохранить" });
    fireEvent.click(save);
    fireEvent.click(save);

    expect(mockRequest).toHaveBeenCalledTimes(1);
  });

  it("shows metadata validation after a required field is touched", () => {
    render(<SourceEditor definition={rssDefinition} reportId="report-1" onSaved={vi.fn()} />);

    fireEvent.change(screen.getByLabelText("Название"), { target: { value: "Python" } });
    fireEvent.change(screen.getByLabelText("Название"), { target: { value: "" } });

    expect(screen.getByText("Заполните поле")).not.toBeNull();
    expect(mockRequest).not.toHaveBeenCalled();
  });

  it("locks an ambiguous create to safe GET reconciliation", async () => {
    mockRequest
      .mockRejectedValueOnce(new ApiError(0, "network_error", "Не удалось выполнить запрос."))
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([]);
    render(
      <SourceEditor
        definition={rssDefinition}
        reportId="report-1"
        knownSourceIds={["source-old"]}
        onSaved={vi.fn()}
        onCancel={vi.fn()}
      />,
    );
    fireEvent.change(screen.getByLabelText("Название"), { target: { value: "Python" } });
    fireEvent.change(screen.getByLabelText("URL"), { target: { value: "https://example.com/feed" } });
    fireEvent.click(screen.getByRole("button", { name: "Сохранить" }));

    expect(await screen.findByText(/Создание могло завершиться/)).not.toBeNull();
    expect((screen.getByRole("button", { name: "Отмена" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Проверить ещё раз" }));

    await waitFor(() => expect(mockRequest).toHaveBeenCalledTimes(3));
    expect(mockRequest.mock.calls.filter(([, init]) => (init as RequestInit | undefined)?.method === "POST")).toHaveLength(1);
    expect(mockRequest).toHaveBeenNthCalledWith(2, "/api/v1/reports/report-1/sources");
    expect(mockRequest).toHaveBeenNthCalledWith(3, "/api/v1/reports/report-1/sources");
  });
});
