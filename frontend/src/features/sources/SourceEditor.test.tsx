import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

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
    { name: "users", label: "Пользователи", input_type: "string_list", required: true, advanced: false, default: [], constraints: { min_length: 1, max_length: 100, item_max_length: 32 }, options: [] },
    { name: "enabled", label: "Источник включён", input_type: "toggle", required: false, advanced: false, default: true, constraints: {}, options: [] },
    { name: "mode", label: "Режим", input_type: "select", required: false, advanced: true, default: "apify", constraints: {}, options: [{ value: "apify", label: "Apify" }] },
    { name: "fetch_limit", label: "Количество", input_type: "number", required: false, advanced: false, default: 10, constraints: { min: 1, max: 100 }, options: [] },
  ],
};

const telegramDefinition: SourceFormDefinition = {
  type: "telegram",
  label: "Telegram",
  stability: "stable",
  fields: [
    { name: "channel", label: "Канал", input_type: "text", required: true, advanced: false, default: null, constraints: {}, options: [] },
    { name: "enabled", label: "Telegram включён", input_type: "toggle", required: false, advanced: false, default: true, constraints: {}, options: [] },
  ],
};

const redditDefinition: SourceFormDefinition = {
  type: "reddit",
  label: "Reddit",
  stability: "beta",
  fields: [
    { name: "subreddit", label: "Сабреддит", input_type: "text", required: false, advanced: false, default: null, constraints: {}, options: [] },
    { name: "enabled", label: "Reddit включён", input_type: "toggle", required: false, advanced: false, default: true, constraints: {}, options: [] },
  ],
};

const googleNewsDefinition: SourceFormDefinition = {
  type: "google_news",
  label: "Google Новости",
  stability: "beta",
  fields: [
    { name: "query", label: "Запрос", input_type: "text", required: true, advanced: false, default: null, constraints: {}, options: [] },
    { name: "enabled", label: "Google включён", input_type: "toggle", required: false, advanced: false, default: true, constraints: {}, options: [] },
    { name: "language", label: "Язык", input_type: "text", required: false, advanced: false, default: "en", constraints: {}, options: [] },
    { name: "country", label: "Страна", input_type: "text", required: false, advanced: false, default: "US", constraints: {}, options: [] },
  ],
};

const openBBDefinition: SourceFormDefinition = {
  type: "openbb",
  label: "OpenBB",
  stability: "optional",
  fields: [
    { name: "name", label: "Список", input_type: "text", required: true, advanced: false, default: null, constraints: {}, options: [] },
    { name: "symbols", label: "Тикеры", input_type: "string_list", required: true, advanced: false, default: [], constraints: {}, options: [] },
    { name: "enabled", label: "OpenBB включён", input_type: "toggle", required: false, advanced: false, default: true, constraints: {}, options: [] },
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
    delete window.Telegram;
  });

  afterEach(() => delete window.Telegram);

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

  it("allows a string_list over 100 characters when it stays within the item-count limit", async () => {
    const list = [
      "user_aaaaaaaaaaaaaaaaaaaaaaaaa",
      "user_bbbbbbbbbbbbbbbbbbbbbbbbb",
      "user_ccccccccccccccccccccccccc",
      "user_ddddddddddddddddddddddddd",
    ];
    const saved: SourceResponse = {
      id: "source-twitter",
      report_id: "report-1",
      source_type: "twitter",
      display_name: `@${list[0]}`,
      enabled: true,
      config: { users: list, enabled: true, mode: "apify", fetch_limit: 10 },
    };
    mockRequest.mockResolvedValueOnce(saved);
    render(<SourceEditor definition={twitterDefinition} reportId="report-1" onSaved={vi.fn()} />);
    const users = screen.getByLabelText("Пользователи") as HTMLTextAreaElement;

    expect(list.join(",").length).toBeGreaterThan(100);
    expect(users.maxLength).toBe(-1);
    fireEvent.change(users, { target: { value: list.join(",") } });
    fireEvent.click(screen.getByRole("button", { name: "Сохранить" }));

    await waitFor(() => {
      const [, init] = mockRequest.mock.calls[0] as [string, RequestInit];
      expect(JSON.parse(String(init.body)).config.users).toEqual(list);
    });
  });

  it("omits a blank optional number so backend metadata defaults apply", async () => {
    const saved: SourceResponse = {
      id: "source-twitter",
      report_id: "report-1",
      source_type: "twitter",
      display_name: "@alice",
      enabled: true,
      config: { users: ["alice"], enabled: true, mode: "apify", fetch_limit: 10 },
    };
    mockRequest.mockResolvedValueOnce(saved);
    render(<SourceEditor definition={twitterDefinition} reportId="report-1" onSaved={vi.fn()} />);
    fireEvent.change(screen.getByLabelText("Пользователи"), { target: { value: "alice" } });
    fireEvent.change(screen.getByLabelText("Количество"), { target: { value: "" } });

    expect(screen.queryByText("Укажите число")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Сохранить" }));

    await waitFor(() => {
      const body = JSON.parse(String((mockRequest.mock.calls[0]?.[1] as RequestInit).body));
      expect(body.config).not.toHaveProperty("fetch_limit");
      expect(JSON.stringify(body)).not.toContain("NaN");
      expect(JSON.stringify(body)).not.toContain("null");
    });
  });

  it("keeps a blank required number invalid", () => {
    const requiredNumber: SourceFormDefinition = {
      type: "required-number",
      label: "Required number",
      stability: "stable",
      fields: [
        { name: "limit", label: "Обязательное число", input_type: "number", required: true, advanced: false, default: 5, constraints: { min: 1 }, options: [] },
        { name: "enabled", label: "Включён", input_type: "toggle", required: false, advanced: false, default: true, constraints: {}, options: [] },
      ],
    };
    render(<SourceEditor definition={requiredNumber} reportId="report-1" onSaved={vi.fn()} />);

    fireEvent.change(screen.getByLabelText("Обязательное число"), { target: { value: "" } });

    expect(screen.getByText("Заполните поле")).not.toBeNull();
    expect((screen.getByRole("button", { name: "Сохранить" }) as HTMLButtonElement).disabled).toBe(true);
    expect(mockRequest).not.toHaveBeenCalled();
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

  it("maps nested advanced errors and exposes form-level backend detail without echoing the draft", async () => {
    mockRequest.mockRejectedValueOnce(
      new ApiError(422, "validation_error", "Проверьте поля", {
        "config.category": "Категория недоступна",
        config: "Конфигурация отклонена",
        source_type: "Тип источника недоступен",
        request: "Запрос отклонён",
        root: "Форма отклонена",
      }),
    );
    render(<SourceEditor definition={rssDefinition} reportId="report-1" onSaved={vi.fn()} />);
    fireEvent.change(screen.getByLabelText("Название"), { target: { value: "Private" } });
    fireEvent.change(screen.getByLabelText("URL"), { target: { value: "https://user:submitted-secret@example.com/feed" } });
    fireEvent.click(screen.getByRole("button", { name: "Сохранить" }));

    expect(await screen.findByText("Категория недоступна")).not.toBeNull();
    expect(screen.getByLabelText("Категория")).not.toBeNull();
    const details = screen.getByRole("alert", { name: "Ошибки формы источника" });
    expect(details.textContent).toContain("Конфигурация отклонена");
    expect(details.textContent).toContain("Тип источника недоступен");
    expect(details.textContent).toContain("Запрос отклонён");
    expect(details.textContent).toContain("Форма отклонена");
    expect(details.textContent).not.toContain("submitted-secret");
    expect(screen.getByRole("button", { name: "Скрыть расширенные настройки" })).not.toBeNull();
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

  it("adopts a saved response under React StrictMode", async () => {
    const saved = {
      ...rssSource,
      display_name: "Strict Python",
      config: { ...rssSource.config, name: "Strict Python" },
    };
    const onSaved = vi.fn();
    mockRequest.mockResolvedValueOnce(saved);
    render(
      <SourceEditor definition={rssDefinition} reportId="report-1" source={rssSource} onSaved={onSaved} />,
      { reactStrictMode: true },
    );

    fireEvent.change(screen.getByLabelText("Название"), { target: { value: "Strict Python" } });
    fireEvent.click(screen.getByRole("button", { name: "Сохранить" }));

    expect(await screen.findByText("Сохранено")).not.toBeNull();
    expect(onSaved).toHaveBeenCalledWith(saved);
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
    const onBusyChange = vi.fn();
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
        onBusyChange={onBusyChange}
      />,
    );
    fireEvent.change(screen.getByLabelText("Название"), { target: { value: "Python" } });
    fireEvent.change(screen.getByLabelText("URL"), { target: { value: "https://example.com/feed" } });
    fireEvent.click(screen.getByRole("button", { name: "Сохранить" }));

    expect(await screen.findByText(/Создание могло завершиться/)).not.toBeNull();
    expect((screen.getByRole("button", { name: "Отмена" }) as HTMLButtonElement).disabled).toBe(true);
    expect(onBusyChange).toHaveBeenLastCalledWith(true);
    fireEvent.click(screen.getByRole("button", { name: "Проверить ещё раз" }));

    await waitFor(() => expect(mockRequest).toHaveBeenCalledTimes(3));
    expect(mockRequest.mock.calls.filter(([, init]) => (init as RequestInit | undefined)?.method === "POST")).toHaveLength(1);
    expect(mockRequest).toHaveBeenNthCalledWith(2, "/api/v1/reports/report-1/sources");
    expect(mockRequest).toHaveBeenNthCalledWith(3, "/api/v1/reports/report-1/sources");
    expect(onBusyChange).toHaveBeenLastCalledWith(true);
  });

  it.each([
    {
      name: "Telegram username",
      definition: telegramDefinition,
      inputs: [["Канал", "@python_news"]],
      displayName: "python_news",
      config: { channel: "python_news", enabled: true },
    },
    {
      name: "Reddit prefix",
      definition: redditDefinition,
      inputs: [["Сабреддит", "r/python"]],
      displayName: "r/python",
      config: { subreddit: "python", enabled: true },
    },
    {
      name: "Google locale case",
      definition: googleNewsDefinition,
      inputs: [["Запрос", "AI"], ["Язык", "EN"], ["Страна", "us"]],
      displayName: "AI",
      config: { query: "AI", enabled: true, language: "en", country: "US" },
    },
    {
      name: "OpenBB ticker case",
      definition: openBBDefinition,
      inputs: [["Список", "Tech"], ["Тикеры", "nvda, MSFT, nvda"]],
      displayName: "Tech",
      config: { name: "Tech", symbols: ["NVDA", "MSFT"], enabled: true },
    },
    {
      name: "RSS HttpUrl",
      definition: rssDefinition,
      inputs: [["Название", "Python"], ["URL", "HTTPS://EXAMPLE.COM"]],
      displayName: "Python",
      config: { name: "Python", url: "https://example.com/", enabled: true },
    },
  ])("reconciles backend-normalized $name without adopting a known duplicate", async ({ definition, inputs, displayName, config }) => {
    const known: SourceResponse = {
      id: "source-known",
      report_id: "report-1",
      source_type: definition.type,
      display_name: displayName,
      enabled: true,
      config,
    };
    const created = { ...known, id: `source-new-${definition.type}` };
    const onSaved = vi.fn();
    mockRequest
      .mockRejectedValueOnce(new ApiError(0, "network_error", "Не удалось выполнить запрос."))
      .mockResolvedValueOnce([known, created]);
    render(
      <SourceEditor
        definition={definition}
        reportId="report-1"
        knownSourceIds={[known.id]}
        onSaved={onSaved}
      />,
    );
    for (const [label, value] of inputs) {
      fireEvent.change(screen.getByLabelText(label), { target: { value } });
    }
    fireEvent.click(screen.getByRole("button", { name: "Сохранить" }));

    await waitFor(() => expect(onSaved).toHaveBeenCalledWith(created));
    expect(onSaved).not.toHaveBeenCalledWith(known);
    expect(mockRequest.mock.calls.filter(([, init]) => (init as RequestInit | undefined)?.method === "POST")).toHaveLength(1);
  });

  it("owns Telegram MainButton while the source form is active and cleans its dirty lifecycle", async () => {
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
    const enableClosingConfirmation = vi.fn();
    const disableClosingConfirmation = vi.fn();
    window.Telegram = {
      WebApp: {
        initData: "signed",
        MainButton: mainButton,
        enableClosingConfirmation,
        disableClosingConfirmation,
        ready: vi.fn(),
        expand: vi.fn(),
      },
    };
    mockRequest.mockResolvedValueOnce(rssSource);
    const view = render(<SourceEditor definition={rssDefinition} reportId="report-1" onSaved={vi.fn()} />);
    expect(mainButton.setText).toHaveBeenCalledWith("Сохранить источник");
    expect(mainButton.disable).toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText("Название"), { target: { value: "Python" } });
    fireEvent.change(screen.getByLabelText("URL"), { target: { value: "https://example.com/feed" } });
    expect(mainButton.enable).toHaveBeenCalled();
    expect(enableClosingConfirmation).toHaveBeenCalled();
    listener?.();
    expect(await screen.findByText("Сохранено")).not.toBeNull();

    view.unmount();
    expect(mainButton.offClick).toHaveBeenCalled();
    expect(mainButton.hide).toHaveBeenCalled();
    expect(disableClosingConfirmation).toHaveBeenCalled();
  });
});
