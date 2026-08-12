import { useCallback, useEffect, useRef, useState } from "react";

import { ApiError, api } from "../../api";
import { ConfirmSheet } from "../../components/ConfirmSheet";
import { telegram } from "../../telegram";
import {
  EMPTY_CREDENTIAL_STATUS,
  exactCredentialStatus,
  projectCredentialStatus,
  safeCredentialMask,
} from "./credentialStatus";
import type { DeepSeekCredentialStatus } from "./credentialStatus";

export type { DeepSeekCredentialStatus } from "./credentialStatus";

export type CredentialChange = "saved" | "deleted";

type CredentialEditorProps = {
  status: DeepSeekCredentialStatus;
  onChanged: (status: DeepSeekCredentialStatus, change: CredentialChange) => void;
  onBusyChange?: (busy: boolean) => void;
  onDirtyChange?: (dirty: boolean) => void;
  onUnauthorized?: () => void;
  suspended?: boolean;
};

type Confirmation = "replace" | "delete" | null;
type Operation = "put" | "delete";
type Notice = {
  kind: "error" | "success";
  text: string;
  action?: "save" | "delete";
};

function putErrorMessage(error: unknown): string {
  if (!(error instanceof ApiError)) return "Не удалось сохранить ключ. Повторите попытку позже.";
  if (error.status === 401) return "Откройте Mini App заново";
  if (error.code === "invalid_credential" || error.code === "invalid_key") {
    return "Ключ DeepSeek отклонён провайдером";
  }
  if (error.code === "credential_verification_unavailable" || error.status === 503) {
    return "Не удалось проверить ключ. Повторите попытку позже";
  }
  if (error.status === 422) return "Ключ DeepSeek не принят. Проверьте формат и попробуйте снова.";
  if (error.status === 0) return "Не удалось сохранить ключ. Проверьте соединение и повторите попытку.";
  return "Не удалось сохранить ключ. Повторите попытку позже.";
}

function deleteErrorMessage(error: unknown): string {
  if (error instanceof ApiError && error.status === 401) return "Откройте Mini App заново";
  if (error instanceof ApiError && error.status === 0) {
    return "Не удалось подтвердить удаление ключа. Проверьте соединение и повторите попытку.";
  }
  return "Не удалось удалить ключ. Повторите попытку позже.";
}

function validationLabel(status: DeepSeekCredentialStatus): string {
  if (!status.present) return "Ключ не добавлен";
  if (status.validation_status === "valid") return "Ключ подключён";
  if (status.validation_status === "invalid") return "Ключ требует замены";
  return "Ключ сохранён";
}

function sameCredentialStatus(left: DeepSeekCredentialStatus, right: DeepSeekCredentialStatus): boolean {
  return left.present === right.present
    && left.key_mask === right.key_mask
    && left.validation_status === right.validation_status
    && left.last_validated_at === right.last_validated_at;
}

export function CredentialEditor({
  status,
  onChanged,
  onBusyChange,
  onDirtyChange,
  onUnauthorized,
  suspended = false,
}: CredentialEditorProps) {
  const [safeStatus, setSafeStatus] = useState(() => projectCredentialStatus(status));
  const [hasDraft, setHasDraft] = useState(false);
  const [busy, setBusy] = useState<Operation | null>(null);
  const [confirmation, setConfirmation] = useState<Confirmation>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const mutationLock = useRef<Operation | null>(null);
  const suspendedRef = useRef(suspended);
  const mounted = useRef(true);
  const generation = useRef(0);
  suspendedRef.current = suspended;

  useEffect(() => {
    setSafeStatus(projectCredentialStatus(status));
  }, [status.present, status.key_mask, status.validation_status, status.last_validated_at]);

  useEffect(() => {
    if (suspended) setConfirmation(null);
  }, [suspended]);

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
      onBusyChange?.(false);
    };
  }, [onBusyChange, onDirtyChange]);

  useEffect(() => telegram.bindClosingConfirmation(hasDraft), [hasDraft]);

  const adoptSaved = useCallback((projected: DeepSeekCredentialStatus) => {
    setSafeStatus(projected);
    clearDraft();
    setNotice({ kind: "success", text: "Ключ DeepSeek сохранён. Отчёты включены." });
    onChanged(projected, "saved");
  }, [clearDraft, onChanged]);

  const put = useCallback(async () => {
    const input = inputRef.current;
    if (!input || !input.value || mutationLock.current || suspendedRef.current) return;
    mutationLock.current = "put";
    onBusyChange?.(true);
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
      const projected = exactCredentialStatus(response);
      if (!projected) {
        setNotice({ kind: "error", text: "Сервис вернул некорректный статус ключа.", action: "save" });
        return;
      }
      adoptSaved(projected);
    } catch (error) {
      body = "";
      if (!mounted.current || generation.current !== requestGeneration) return;
      if (error instanceof ApiError && error.status === 401) onUnauthorized?.();
      if (error instanceof ApiError && error.status === 0) {
        try {
          const reconciled = await api.request<unknown>("/api/v1/credentials/deepseek");
          if (!mounted.current || generation.current !== requestGeneration) return;
          const projected = exactCredentialStatus(reconciled);
          if (projected?.present) {
            if (!safeStatus.present || !sameCredentialStatus(projected, safeStatus)) {
              adoptSaved(projected);
            } else {
              setSafeStatus(projected);
              setNotice({
                kind: "error",
                text: "Не удалось подтвердить замену ключа. Проверьте соединение перед повтором.",
                action: "save",
              });
            }
            return;
          }
        } catch (reconcileError) {
          if (reconcileError instanceof ApiError && reconcileError.status === 401) onUnauthorized?.();
        }
      }
      if (!mounted.current || generation.current !== requestGeneration) return;
      setNotice({ kind: "error", text: putErrorMessage(error), action: "save" });
    } finally {
      body = "";
      if (mutationLock.current === "put") mutationLock.current = null;
      if (mounted.current && generation.current === requestGeneration) setBusy(null);
      onBusyChange?.(false);
    }
  }, [adoptSaved, onBusyChange, onUnauthorized, safeStatus]);

  const requestSave = useCallback(() => {
    if (!inputRef.current?.value || mutationLock.current || busy || confirmation || suspendedRef.current) return;
    if (safeStatus.present) setConfirmation("replace");
    else void put();
  }, [busy, confirmation, put, safeStatus.present]);

  useEffect(() => telegram.bindMainButton({
    text: safeStatus.present ? "Заменить ключ" : "Сохранить ключ",
    enabled: hasDraft && !busy && !confirmation && !suspended,
    busy: busy === "put",
    onClick: requestSave,
  }, 20), [busy, confirmation, hasDraft, requestSave, safeStatus.present, suspended]);

  const adoptDeleted = useCallback(() => {
    setConfirmation(null);
    setSafeStatus(EMPTY_CREDENTIAL_STATUS);
    clearDraft();
    setNotice({ kind: "success", text: "Ключ DeepSeek удалён. Отчёты отключены." });
    onChanged(EMPTY_CREDENTIAL_STATUS, "deleted");
  }, [clearDraft, onChanged]);

  const remove = useCallback(async () => {
    if (!safeStatus.present || mutationLock.current || suspendedRef.current) return;
    mutationLock.current = "delete";
    onBusyChange?.(true);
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
          const projected = exactCredentialStatus(reconciled);
          if (projected && !projected.present) {
            adoptDeleted();
            return;
          }
        } catch (reconcileError) {
          if (reconcileError instanceof ApiError && reconcileError.status === 401) onUnauthorized?.();
        }
      }
      if (!mounted.current || generation.current !== requestGeneration) return;
      setConfirmation(null);
      setNotice({ kind: "error", text: deleteErrorMessage(error), action: "delete" });
    } finally {
      if (mutationLock.current === "delete") mutationLock.current = null;
      if (mounted.current && generation.current === requestGeneration) setBusy(null);
      onBusyChange?.(false);
    }
  }, [adoptDeleted, onBusyChange, onUnauthorized, safeStatus.present]);

  const retrySave = () => {
    if (suspendedRef.current) return;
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
            {safeCredentialMask(safeStatus.key_mask) ? (
              <code>{safeCredentialMask(safeStatus.key_mask)}</code>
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
            disabled={Boolean(busy) || suspended}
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
              <button disabled={Boolean(busy) || suspended} type="button" onClick={retrySave}>Повторить сохранение</button>
            ) : null}
            {notice.action === "delete" ? (
              <button disabled={Boolean(busy) || suspended} type="button" onClick={() => { if (!suspendedRef.current) { setNotice(null); setConfirmation("delete"); } }}>
                Повторить удаление
              </button>
            ) : null}
          </div>
        ) : null}

        <div className="editor-actions credential-actions">
          <button
            className="button button--primary"
            disabled={!hasDraft || Boolean(busy) || Boolean(confirmation) || suspended}
            type="button"
            onClick={requestSave}
          >
            {busy === "put" ? "Сохраняем…" : safeStatus.present ? "Заменить ключ" : "Сохранить ключ"}
          </button>
          {safeStatus.present ? (
            <button
              className="button button--text-danger"
              disabled={Boolean(busy) || suspended}
              type="button"
              onClick={() => { if (!suspendedRef.current) setConfirmation("delete"); }}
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

      {!suspended && confirmation === "replace" ? (
        <ConfirmSheet
          title="Заменить ключ DeepSeek?"
          description="Текущий ключ перестанет использоваться. Новый ключ будет проверен перед сохранением."
          confirmLabel="Да, заменить"
          busy={busy === "put"}
          onCancel={() => setConfirmation(null)}
          onConfirm={() => void put()}
        />
      ) : null}

      {!suspended && confirmation === "delete" ? (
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
