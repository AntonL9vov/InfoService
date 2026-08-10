import { useCallback, useEffect, useRef, useState } from "react";

import { ApiError, api } from "../../api";
import { ConfirmSheet } from "../../components/ConfirmSheet";
import { telegram } from "../../telegram";

export type DeepSeekCredentialStatus = {
  present: boolean;
  key_mask: string | null;
  validation_status: string | null;
  last_validated_at: string | null;
};

export type CredentialChange = "saved" | "deleted";

type CredentialEditorProps = {
  status: DeepSeekCredentialStatus;
  onChanged: (status: DeepSeekCredentialStatus, change: CredentialChange) => void;
  onDirtyChange?: (dirty: boolean) => void;
  onUnauthorized?: () => void;
};

type Confirmation = "replace" | "delete" | null;
type Operation = "put" | "delete";
type Notice = {
  kind: "error" | "success";
  text: string;
  action?: "save" | "delete";
};

const EMPTY_STATUS: DeepSeekCredentialStatus = {
  present: false,
  key_mask: null,
  validation_status: null,
  last_validated_at: null,
};

const SAFE_STATUS_KEYS = new Set([
  "present",
  "key_mask",
  "validation_status",
  "last_validated_at",
]);

function isNullableString(value: unknown): value is string | null {
  return value === null || typeof value === "string";
}

function safeMask(value: string | null): string | null {
  if (
    value === null
    || !value.includes("…")
    || Array.from(value).length > 32
    || /[\u0000-\u001f\u007f]/.test(value)
  ) return null;
  return value;
}

function isSafeStatus(value: unknown): value is DeepSeekCredentialStatus {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  return Object.keys(record).every((key) => SAFE_STATUS_KEYS.has(key))
    && typeof record.present === "boolean"
    && isNullableString(record.key_mask)
    && isNullableString(record.validation_status)
    && isNullableString(record.last_validated_at)
    && (record.present ? safeMask(record.key_mask) !== null : record.key_mask === null);
}

function errorMessage(error: unknown): string {
  return error instanceof ApiError ? error.message : "Не удалось выполнить запрос.";
}

function validationLabel(status: DeepSeekCredentialStatus): string {
  if (!status.present) return "Ключ не добавлен";
  if (status.validation_status === "valid") return "Ключ подключён";
  if (status.validation_status === "invalid") return "Ключ требует замены";
  return "Ключ сохранён";
}

export function CredentialEditor({
  status,
  onChanged,
  onDirtyChange,
  onUnauthorized,
}: CredentialEditorProps) {
  const [safeStatus, setSafeStatus] = useState(status);
  const [hasDraft, setHasDraft] = useState(false);
  const [busy, setBusy] = useState<Operation | null>(null);
  const [confirmation, setConfirmation] = useState<Confirmation>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const mutationLock = useRef<Operation | null>(null);
  const mounted = useRef(true);
  const generation = useRef(0);

  useEffect(() => {
    setSafeStatus(status);
  }, [status]);

  const clearDraft = useCallback(() => {
    if (inputRef.current) inputRef.current.value = "";
    setHasDraft(false);
    onDirtyChange?.(false);
  }, [onDirtyChange]);

  useEffect(() => {
    mounted.current = true;
    const input = inputRef.current;
    return () => {
      mounted.current = false;
      generation.current += 1;
      if (input) input.value = "";
      onDirtyChange?.(false);
    };
  }, [onDirtyChange]);

  useEffect(() => telegram.bindClosingConfirmation(hasDraft), [hasDraft]);

  const put = useCallback(async () => {
    const input = inputRef.current;
    if (!input || !input.value || mutationLock.current) return;
    mutationLock.current = "put";
    const requestGeneration = generation.current;
    let body = JSON.stringify({ key: input.value });
    setBusy("put");
    setConfirmation(null);
    setNotice(null);
    try {
      const response = await api.request<unknown>("/api/v1/credentials/deepseek", {
        method: "PUT",
        body,
      });
      body = "";
      if (!mounted.current || generation.current !== requestGeneration) return;
      if (!isSafeStatus(response)) {
        setNotice({ kind: "error", text: "Сервис вернул некорректный статус ключа.", action: "save" });
        return;
      }
      setSafeStatus(response);
      clearDraft();
      setNotice({ kind: "success", text: "Ключ DeepSeek сохранён. Отчёты включены." });
      onChanged(response, "saved");
    } catch (error) {
      body = "";
      if (!mounted.current || generation.current !== requestGeneration) return;
      if (error instanceof ApiError && error.status === 401) onUnauthorized?.();
      setNotice({ kind: "error", text: errorMessage(error), action: "save" });
    } finally {
      body = "";
      if (mutationLock.current === "put") mutationLock.current = null;
      if (mounted.current && generation.current === requestGeneration) setBusy(null);
    }
  }, [clearDraft, onChanged, onUnauthorized]);

  const requestSave = useCallback(() => {
    if (!inputRef.current?.value || mutationLock.current || busy || confirmation) return;
    if (safeStatus.present) setConfirmation("replace");
    else void put();
  }, [busy, confirmation, put, safeStatus.present]);

  useEffect(() => telegram.bindMainButton({
    text: safeStatus.present ? "Заменить ключ" : "Сохранить ключ",
    enabled: hasDraft && !busy && !confirmation,
    busy: busy === "put",
    onClick: requestSave,
  }, 20), [busy, confirmation, hasDraft, requestSave, safeStatus.present]);

  const adoptDeleted = useCallback(() => {
    setConfirmation(null);
    setSafeStatus(EMPTY_STATUS);
    clearDraft();
    setNotice({ kind: "success", text: "Ключ DeepSeek удалён. Отчёты отключены." });
    onChanged(EMPTY_STATUS, "deleted");
  }, [clearDraft, onChanged]);

  const remove = useCallback(async () => {
    if (!safeStatus.present || mutationLock.current) return;
    mutationLock.current = "delete";
    const requestGeneration = generation.current;
    setBusy("delete");
    setNotice(null);
    try {
      await api.request<void>("/api/v1/credentials/deepseek", { method: "DELETE" });
      if (!mounted.current || generation.current !== requestGeneration) return;
      adoptDeleted();
    } catch (error) {
      if (!mounted.current || generation.current !== requestGeneration) return;
      if (error instanceof ApiError && error.status === 401) onUnauthorized?.();
      if (error instanceof ApiError && error.status === 0) {
        try {
          const reconciled = await api.request<unknown>("/api/v1/credentials/deepseek");
          if (!mounted.current || generation.current !== requestGeneration) return;
          if (isSafeStatus(reconciled) && !reconciled.present) {
            adoptDeleted();
            return;
          }
        } catch (reconcileError) {
          if (reconcileError instanceof ApiError && reconcileError.status === 401) onUnauthorized?.();
        }
      }
      if (!mounted.current || generation.current !== requestGeneration) return;
      setConfirmation(null);
      setNotice({ kind: "error", text: errorMessage(error), action: "delete" });
    } finally {
      if (mutationLock.current === "delete") mutationLock.current = null;
      if (mounted.current && generation.current === requestGeneration) setBusy(null);
    }
  }, [adoptDeleted, onUnauthorized, safeStatus.present]);

  const retrySave = () => {
    setNotice(null);
    if (safeStatus.present) setConfirmation("replace");
    else void put();
  };

  return (
    <section className="credential-editor" aria-labelledby="deepseek-credential-title">
      <div className="credential-card">
        <div className="credential-card__heading">
          <div>
            <span className="credential-card__eyebrow">Провайдер ИИ</span>
            <h2 id="deepseek-credential-title">DeepSeek</h2>
          </div>
          <span className={`status-pill ${safeStatus.present ? "status-pill--enabled" : "status-pill--paused"}`}>
            <span aria-hidden="true" />{validationLabel(safeStatus)}
          </span>
        </div>

        {safeStatus.present ? (
          <div className="credential-mask" aria-label="Сохранённый ключ">
            <span>Текущий ключ</span>
            {safeMask(safeStatus.key_mask) ? (
              <code>{safeMask(safeStatus.key_mask)}</code>
            ) : (
              <span>Маска ключа недоступна</span>
            )}
          </div>
        ) : (
          <p className="credential-help">Добавьте ключ DeepSeek, чтобы включить создание обзоров.</p>
        )}

        <div className="field">
          <label htmlFor="deepseek-new-key">Новый ключ</label>
          <input
            autoComplete="new-password"
            disabled={Boolean(busy)}
            id="deepseek-new-key"
            maxLength={4096}
            onChange={(event) => {
              const dirty = event.currentTarget.value.length > 0;
              setHasDraft(dirty);
              onDirtyChange?.(dirty);
              setNotice(null);
            }}
            ref={inputRef}
            type="password"
          />
          <small>Ключ отправляется только при сохранении и больше не показывается целиком.</small>
        </div>

        {notice ? (
          <div className={`notice notice--${notice.kind}`} role={notice.kind === "error" ? "alert" : "status"}>
            <span>{notice.text}</span>
            {notice.action === "save" ? (
              <button disabled={Boolean(busy)} type="button" onClick={retrySave}>Повторить сохранение</button>
            ) : null}
            {notice.action === "delete" ? (
              <button disabled={Boolean(busy)} type="button" onClick={() => { setNotice(null); setConfirmation("delete"); }}>
                Повторить удаление
              </button>
            ) : null}
          </div>
        ) : null}

        <div className="editor-actions credential-actions">
          <button
            className="button button--primary"
            disabled={!hasDraft || Boolean(busy) || Boolean(confirmation)}
            type="button"
            onClick={requestSave}
          >
            {busy === "put" ? "Сохраняем…" : safeStatus.present ? "Заменить ключ" : "Сохранить ключ"}
          </button>
          {safeStatus.present ? (
            <button
              className="button button--text-danger"
              disabled={Boolean(busy)}
              type="button"
              onClick={() => setConfirmation("delete")}
            >
              Удалить ключ
            </button>
          ) : null}
        </div>
      </div>

      <aside className="credential-impact">
        <strong>Как ключ влияет на отчёты</strong>
        <p>После добавления ключа отчёты включаются. При удалении ключа все ваши отчёты отключаются до следующего добавления.</p>
      </aside>

      {confirmation === "replace" ? (
        <ConfirmSheet
          title="Заменить ключ DeepSeek?"
          description="Текущий ключ перестанет использоваться. Новый ключ будет проверен перед сохранением."
          confirmLabel="Да, заменить"
          busy={busy === "put"}
          onCancel={() => setConfirmation(null)}
          onConfirm={() => void put()}
        />
      ) : null}

      {confirmation === "delete" ? (
        <ConfirmSheet
          title="Удалить ключ DeepSeek?"
          description="Ключ будет удалён, а все отчёты будут отключены до добавления нового ключа."
          confirmLabel="Да, удалить"
          busy={busy === "delete"}
          onCancel={() => setConfirmation(null)}
          onConfirm={() => void remove()}
        />
      ) : null}
    </section>
  );
}
