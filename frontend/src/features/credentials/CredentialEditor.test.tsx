import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ApiError } from "../../api";
import {
  CredentialEditor,
  type CredentialChange,
  type DeepSeekCredentialStatus,
} from "./CredentialEditor";

const { mockRequest } = vi.hoisted(() => ({ mockRequest: vi.fn() }));

vi.mock("../../api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../api")>();
  return { ...actual, api: { request: mockRequest } };
});

const storedStatus: DeepSeekCredentialStatus = {
  present: true,
  key_mask: "sk-…abcd",
  validation_status: "valid",
  last_validated_at: "2026-08-10T08:00:00Z",
};

const emptyStatus: DeepSeekCredentialStatus = {
  present: false,
  key_mask: null,
  validation_status: null,
  last_validated_at: null,
};

type MainButtonFake = {
  setText: ReturnType<typeof vi.fn>;
  show: ReturnType<typeof vi.fn>;
  hide: ReturnType<typeof vi.fn>;
  enable: ReturnType<typeof vi.fn>;
  disable: ReturnType<typeof vi.fn>;
  onClick: ReturnType<typeof vi.fn>;
  offClick: ReturnType<typeof vi.fn>;
  emitClick: () => void;
};

function mainButtonFake(): MainButtonFake {
  let listener: (() => void) | undefined;
  return {
    setText: vi.fn(),
    show: vi.fn(),
    hide: vi.fn(),
    enable: vi.fn(),
    disable: vi.fn(),
    onClick: vi.fn((next: () => void) => { listener = next; }),
    offClick: vi.fn((current: () => void) => {
      if (listener === current) listener = undefined;
    }),
    emitClick: () => listener?.(),
  };
}

describe("CredentialEditor", () => {
  beforeEach(() => {
    mockRequest.mockReset();
    delete window.Telegram;
  });

  afterEach(() => {
    delete window.Telegram;
  });

  it("shows only the safe mask and never pre-fills a stored key", () => {
    render(<CredentialEditor status={storedStatus} onChanged={vi.fn()} />);

    expect(screen.getByText("sk-…abcd")).not.toBeNull();
    const input = screen.getByLabelText("Новый ключ") as HTMLInputElement;
    expect(input.value).toBe("");
    expect(input.type).toBe("password");
    expect(input.autocomplete).toBe("new-password");
    expect(document.body.textContent).not.toContain("ciphertext");
  });

  it("refuses to render a status value that is not shaped like a safe mask", () => {
    render(
      <CredentialEditor
        status={{ ...storedStatus, key_mask: "sk-existing-plaintext" }}
        onChanged={vi.fn()}
      />,
    );

    expect(document.body.textContent).not.toContain("sk-existing-plaintext");
    expect(screen.getByText("Ключ не добавлен")).not.toBeNull();
  });

  it.each([
    ["…", true],
    ["abc…defg", true],
    ["sk-…abcd", true],
    ["sk-live-secret…abcd", false],
    ["ab…cdef", false],
    ["abcd…efgh", false],
    ["abc…def!", false],
    ["abc…дефг", false],
    ["abc...defg", false],
  ])("accepts only the exact backend mask grammar for %s", (keyMask, accepted) => {
    render(
      <CredentialEditor
        status={{ ...storedStatus, key_mask: keyMask }}
        onChanged={vi.fn()}
      />,
    );

    if (accepted) expect(screen.getByText(keyMask)).not.toBeNull();
    else {
      expect(document.body.textContent).not.toContain(keyMask);
      expect(screen.getByText("Ключ не добавлен")).not.toBeNull();
    }
  });

  it("projects an untrusted status prop before retaining it locally", () => {
    const status = {
      ...storedStatus,
      key_mask: "abc…defg",
      ciphertext: "forbidden-ciphertext",
      model: "forbidden-model",
      base_url: "https://forbidden.example",
    } as unknown as DeepSeekCredentialStatus;
    const view = render(<CredentialEditor status={status} onChanged={vi.fn()} />);
    expect(screen.getByText("abc…defg")).not.toBeNull();

    Object.assign(status, {
      present: false,
      key_mask: "sk-live-secret…abcd",
      ciphertext: "changed-forbidden-ciphertext",
    });
    view.rerender(<CredentialEditor status={status} onChanged={vi.fn()} />);

    expect(document.body.textContent).not.toContain("sk-live-secret");
    expect(document.body.textContent).not.toContain("forbidden");
  });

  it("sends a complete new key and adopts only the safe PUT response", async () => {
    const saved: DeepSeekCredentialStatus = {
      present: true,
      key_mask: "sk-…safe",
      validation_status: "unknown",
      last_validated_at: null,
    };
    const onChanged = vi.fn();
    mockRequest.mockResolvedValueOnce(saved);
    render(<CredentialEditor status={emptyStatus} onChanged={onChanged} />);
    const input = screen.getByLabelText("Новый ключ") as HTMLInputElement;

    fireEvent.change(input, { target: { value: "sk-new-secret" } });
    fireEvent.click(screen.getByRole("button", { name: "Сохранить ключ" }));

    await waitFor(() => expect(onChanged).toHaveBeenCalledWith(saved, "saved" satisfies CredentialChange));
    const [path, init] = mockRequest.mock.calls[0] as [string, RequestInit];
    expect(path).toBe("/api/v1/credentials/deepseek");
    expect(init.method).toBe("PUT");
    expect(JSON.parse(String(init.body))).toEqual({ key: "sk-new-secret" });
    expect(input.value).toBe("");
    expect(screen.getByText("sk-…safe")).not.toBeNull();
    expect(document.body.textContent).not.toContain("sk-new-secret");
  });

  it("rejects a PUT response containing fields outside the safe status projection", async () => {
    const onChanged = vi.fn();
    mockRequest.mockResolvedValueOnce({ ...storedStatus, ciphertext: "encrypted-secret-value" });
    render(<CredentialEditor status={emptyStatus} onChanged={onChanged} />);
    const input = screen.getByLabelText("Новый ключ") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "draft-key" } });
    fireEvent.click(screen.getByRole("button", { name: "Сохранить ключ" }));

    expect(await screen.findByText("Сервис вернул некорректный статус ключа.")).not.toBeNull();
    expect(input.value).toBe("draft-key");
    expect(onChanged).not.toHaveBeenCalled();
    expect(document.body.textContent).not.toContain("encrypted-secret-value");
  });

  it("requires confirmation before replacement and never repeats the secret in the dialog", async () => {
    mockRequest.mockResolvedValueOnce({ ...storedStatus, key_mask: "sk-…next" });
    render(<CredentialEditor status={storedStatus} onChanged={vi.fn()} />);
    const input = screen.getByLabelText("Новый ключ") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "sk-new-secret" } });

    fireEvent.click(screen.getByRole("button", { name: "Заменить ключ" }));
    expect(mockRequest).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog").textContent).not.toContain("sk-new-secret");
    fireEvent.click(screen.getByRole("button", { name: "Да, заменить" }));

    await waitFor(() => expect(mockRequest).toHaveBeenCalledWith(
      "/api/v1/credentials/deepseek",
      expect.objectContaining({ method: "PUT" }),
    ));
  });

  it.each([
    [422, "invalid_credential", "Ключ DeepSeek отклонён провайдером"],
    [503, "credential_verification_unavailable", "Не удалось проверить ключ. Повторите попытку позже"],
  ])("keeps a rejected key for correction after status %i", async (status, code, message) => {
    mockRequest.mockRejectedValueOnce(new ApiError(status, code, message));
    render(<CredentialEditor status={emptyStatus} onChanged={vi.fn()} />);
    const input = screen.getByLabelText("Новый ключ") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "bad-key" } });
    fireEvent.click(screen.getByRole("button", { name: "Сохранить ключ" }));

    expect(await screen.findByText(message)).not.toBeNull();
    expect(input.value).toBe("bad-key");
    expect(screen.getByRole("button", { name: "Повторить сохранение" })).not.toBeNull();
  });

  it("reconciles an ambiguous PUT with a safe GET instead of sending the key twice", async () => {
    const reconciledStatus = { ...storedStatus, key_mask: "sk-…save" };
    const onChanged = vi.fn();
    mockRequest
      .mockRejectedValueOnce(new ApiError(0, "network_error", "Не удалось выполнить запрос."))
      .mockResolvedValueOnce(reconciledStatus);
    render(<CredentialEditor status={emptyStatus} onChanged={onChanged} />);
    const input = screen.getByLabelText("Новый ключ") as HTMLInputElement;

    fireEvent.change(input, { target: { value: "sk-ambiguous-secret" } });
    fireEvent.click(screen.getByRole("button", { name: "Сохранить ключ" }));

    await waitFor(() => expect(onChanged).toHaveBeenCalledWith(reconciledStatus, "saved"));
    expect(mockRequest).toHaveBeenNthCalledWith(
      1,
      "/api/v1/credentials/deepseek",
      expect.objectContaining({ method: "PUT" }),
    );
    expect(mockRequest).toHaveBeenNthCalledWith(2, "/api/v1/credentials/deepseek");
    expect(mockRequest.mock.calls.filter(([, init]) => (init as RequestInit | undefined)?.method === "PUT")).toHaveLength(1);
    expect(input.value).toBe("");
    expect(screen.queryByRole("button", { name: "Повторить сохранение" })).toBeNull();
  });

  it("does not claim an ambiguous replacement succeeded when GET still shows a stored key", async () => {
    const onChanged = vi.fn();
    mockRequest
      .mockRejectedValueOnce(new ApiError(0, "network_error", "Не удалось выполнить запрос."))
      .mockResolvedValueOnce(storedStatus);
    render(<CredentialEditor status={storedStatus} onChanged={onChanged} />);
    const input = screen.getByLabelText("Новый ключ") as HTMLInputElement;

    fireEvent.change(input, { target: { value: "sk-ambiguous-replacement" } });
    fireEvent.click(screen.getByRole("button", { name: "Заменить ключ" }));
    fireEvent.click(screen.getByRole("button", { name: "Да, заменить" }));

    expect(await screen.findByText("Не удалось подтвердить замену ключа. Проверьте соединение перед повтором.")).not.toBeNull();
    expect(onChanged).not.toHaveBeenCalled();
    expect(input.value).toBe("sk-ambiguous-replacement");
    expect(screen.getByRole("button", { name: "Повторить сохранение" })).not.toBeNull();
    expect(document.body.textContent).not.toContain("Ключ DeepSeek сохранён. Отчёты включены.");
    expect(mockRequest.mock.calls.filter(([, init]) => (init as RequestInit | undefined)?.method === "PUT")).toHaveLength(1);
  });

  it("adopts an ambiguous replacement only when GET proves the safe status changed", async () => {
    const replacedStatus = { ...storedStatus, key_mask: "sk-…next", last_validated_at: "2026-08-12T12:00:00Z" };
    const onChanged = vi.fn();
    mockRequest
      .mockRejectedValueOnce(new ApiError(0, "network_error", "Не удалось выполнить запрос."))
      .mockResolvedValueOnce(replacedStatus);
    render(<CredentialEditor status={storedStatus} onChanged={onChanged} />);
    const input = screen.getByLabelText("Новый ключ") as HTMLInputElement;

    fireEvent.change(input, { target: { value: "sk-replacement" } });
    fireEvent.click(screen.getByRole("button", { name: "Заменить ключ" }));
    fireEvent.click(screen.getByRole("button", { name: "Да, заменить" }));

    await waitFor(() => expect(onChanged).toHaveBeenCalledWith(replacedStatus, "saved"));
    expect(input.value).toBe("");
    expect(screen.getByText("Ключ DeepSeek сохранён. Отчёты включены.")).not.toBeNull();
    expect(mockRequest.mock.calls.filter(([, init]) => (init as RequestInit | undefined)?.method === "PUT")).toHaveLength(1);
  });

  it("never stores or renders credential PUT error messages or fields", async () => {
    const secret = "sk-submitted-private-value";
    mockRequest.mockRejectedValueOnce(new ApiError(
      422,
      "invalid_credential",
      `Ключ отклонён: ${secret}`,
      { key: secret, root: `echo ${secret}` },
    ));
    render(<CredentialEditor status={emptyStatus} onChanged={vi.fn()} />);
    const input = screen.getByLabelText("Новый ключ") as HTMLInputElement;
    fireEvent.change(input, { target: { value: secret } });
    fireEvent.click(screen.getByRole("button", { name: "Сохранить ключ" }));

    expect(await screen.findByText("Ключ DeepSeek отклонён провайдером")).not.toBeNull();
    expect(document.body.textContent).not.toContain(secret);
    expect(document.body.textContent).not.toContain("echo");
    expect(input.value).toBe(secret);
  });

  it("requires confirmation before DELETE and reports that reports were disabled", async () => {
    const onChanged = vi.fn();
    mockRequest.mockResolvedValueOnce(undefined);
    render(<CredentialEditor status={storedStatus} onChanged={onChanged} />);

    fireEvent.click(screen.getByRole("button", { name: "Удалить ключ" }));
    expect(mockRequest).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog").textContent).toContain("все отчёты будут отключены");
    fireEvent.click(screen.getByRole("button", { name: "Да, удалить" }));

    await waitFor(() => expect(onChanged).toHaveBeenCalledWith(emptyStatus, "deleted" satisfies CredentialChange));
    expect(mockRequest).toHaveBeenCalledWith(
      "/api/v1/credentials/deepseek",
      expect.objectContaining({ method: "DELETE" }),
    );
    expect(await screen.findByText(/DeepSeek удалён/)).not.toBeNull();
    expect(screen.getByText(/Отчёты отключены/)).not.toBeNull();
  });

  it("does not repeat a failed DELETE until the user confirms again", async () => {
    mockRequest.mockRejectedValueOnce(new ApiError(503, "unavailable", "Удаление недоступно"));
    render(<CredentialEditor status={storedStatus} onChanged={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "Удалить ключ" }));
    fireEvent.click(screen.getByRole("button", { name: "Да, удалить" }));

    const retry = await screen.findByRole("button", { name: "Повторить удаление" });
    expect(mockRequest).toHaveBeenCalledTimes(1);
    fireEvent.click(retry);
    expect(screen.getByRole("dialog")).not.toBeNull();
    expect(mockRequest).toHaveBeenCalledTimes(1);
  });

  it("never stores or renders DELETE or reconciliation error messages and fields", async () => {
    const secret = "sk-delete-private-value";
    mockRequest
      .mockRejectedValueOnce(new ApiError(0, "network_error", `DELETE ${secret}`, { key: secret }))
      .mockRejectedValueOnce(new ApiError(503, "unavailable", `GET ${secret}`, { root: secret }));
    render(<CredentialEditor status={storedStatus} onChanged={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "Удалить ключ" }));
    fireEvent.click(screen.getByRole("button", { name: "Да, удалить" }));

    expect(await screen.findByText("Не удалось подтвердить удаление ключа. Проверьте соединение и повторите попытку.")).not.toBeNull();
    expect(document.body.textContent).not.toContain(secret);
    expect(document.body.textContent).not.toContain("DELETE");
    expect(document.body.textContent).not.toContain("GET");
  });

  it("reconciles an ambiguous DELETE with a safe GET instead of sending DELETE twice", async () => {
    const onChanged = vi.fn();
    mockRequest
      .mockRejectedValueOnce(new ApiError(0, "network_error", "Не удалось выполнить запрос."))
      .mockResolvedValueOnce(emptyStatus);
    render(<CredentialEditor status={storedStatus} onChanged={onChanged} />);
    fireEvent.click(screen.getByRole("button", { name: "Удалить ключ" }));
    fireEvent.click(screen.getByRole("button", { name: "Да, удалить" }));

    await waitFor(() => expect(onChanged).toHaveBeenCalledWith(emptyStatus, "deleted"));
    expect(mockRequest).toHaveBeenNthCalledWith(
      1,
      "/api/v1/credentials/deepseek",
      expect.objectContaining({ method: "DELETE" }),
    );
    expect(mockRequest).toHaveBeenNthCalledWith(2, "/api/v1/credentials/deepseek");
    expect(mockRequest.mock.calls.filter(([, init]) => (init as RequestInit | undefined)?.method === "DELETE")).toHaveLength(1);
  });

  it("uses an atomic lock for repeated DELETE confirmations", () => {
    mockRequest.mockImplementationOnce(() => new Promise(() => undefined));
    render(<CredentialEditor status={storedStatus} onChanged={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "Удалить ключ" }));
    const confirm = screen.getByRole("button", { name: "Да, удалить" });

    fireEvent.click(confirm);
    fireEvent.click(confirm);

    expect(mockRequest).toHaveBeenCalledTimes(1);
  });

  it("uses one atomic lock for native and stale Telegram PUT callbacks", async () => {
    const mainButton = mainButtonFake();
    window.Telegram = {
      WebApp: {
        initData: "signed",
        MainButton: mainButton,
        ready: vi.fn(),
        expand: vi.fn(),
      },
    };
    let resolveSave: ((value: DeepSeekCredentialStatus) => void) | undefined;
    mockRequest.mockImplementationOnce(() => new Promise((resolve) => { resolveSave = resolve; }));
    render(<CredentialEditor status={emptyStatus} onChanged={vi.fn()} />);
    const input = screen.getByLabelText("Новый ключ");
    fireEvent.change(input, { target: { value: "one-request" } });
    const staleSave = mainButton.emitClick;

    fireEvent.click(screen.getByRole("button", { name: "Сохранить ключ" }));
    staleSave();

    expect(mockRequest).toHaveBeenCalledTimes(1);
    await act(async () => { resolveSave?.({ ...storedStatus, key_mask: "…" }); });
  });

  it("cleans Telegram controls and clears the password field on unmount", () => {
    const mainButton = mainButtonFake();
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
    const view = render(<CredentialEditor status={emptyStatus} onChanged={vi.fn()} />);
    const input = screen.getByLabelText("Новый ключ") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "temporary-secret" } });
    expect(enableClosingConfirmation).toHaveBeenCalled();

    view.unmount();

    expect(input.value).toBe("");
    expect(mainButton.offClick).toHaveBeenCalled();
    expect(mainButton.hide).toHaveBeenCalled();
    expect(disableClosingConfirmation).toHaveBeenCalled();
  });

  it("ignores a stale PUT response after unmount", async () => {
    let resolveSave: ((value: DeepSeekCredentialStatus) => void) | undefined;
    mockRequest.mockImplementationOnce(() => new Promise((resolve) => { resolveSave = resolve; }));
    const onChanged = vi.fn();
    const view = render(<CredentialEditor status={emptyStatus} onChanged={onChanged} />);
    fireEvent.change(screen.getByLabelText("Новый ключ"), { target: { value: "secret" } });
    fireEvent.click(screen.getByRole("button", { name: "Сохранить ключ" }));

    view.unmount();
    await act(async () => { resolveSave?.(storedStatus); });

    expect(onChanged).not.toHaveBeenCalled();
  });
});
