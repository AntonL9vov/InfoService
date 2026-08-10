import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";

import { ApiError, api } from "../../api";
import { DynamicField, type DynamicFieldValue } from "../../components/DynamicField";
import { telegram } from "../../telegram";
import type {
  SourceFieldDefinition,
  SourceFormDefinition,
  SourceResponse,
  SourceWriteRequest,
} from "../../types";

type SourceDraft = Record<string, DynamicFieldValue>;
type FieldErrors = Record<string, string>;
type FormError = { key: string; label: string; message: string };
type NoticeAction = "save" | "reconcile-create";
type Notice = { kind: "error" | "success"; text: string; action?: NoticeAction };

type SourceEditorProps = {
  definition: SourceFormDefinition;
  reportId: string;
  source?: SourceResponse | null;
  knownSourceIds?: readonly string[];
  onSaved: (source: SourceResponse) => void;
  onCancel?: () => void;
  onDirtyChange?: (dirty: boolean) => void;
  onBusyChange?: (busy: boolean) => void;
  listMutationLock?: { current: boolean };
  suspended?: boolean;
};

const EMPTY_SOURCE_IDS: readonly string[] = [];

function own(record: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(record, key);
}

function fieldValue(field: SourceFieldDefinition, source?: SourceResponse | null): DynamicFieldValue {
  let value: unknown;
  if (field.name === "enabled" && source) value = source.enabled;
  else if (source && own(source.config, field.name)) value = source.config[field.name];
  else value = field.default;

  if (field.input_type === "toggle") return typeof value === "boolean" ? value : false;
  if (field.input_type === "string_list") {
    return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string").join(", ") : "";
  }
  if (value === null || value === undefined || value === "") {
    return field.input_type === "select" ? (field.options[0]?.value ?? "") : "";
  }
  return String(value);
}

function draftFrom(definition: SourceFormDefinition, source?: SourceResponse | null): SourceDraft {
  return Object.fromEntries(definition.fields.map((field) => [field.name, fieldValue(field, source)]));
}

function uniqueStrings(value: string): string[] {
  return [...new Set(value.split(/[\n,]/).map((item) => item.trim()).filter(Boolean))];
}

function fieldIsVisible(definition: SourceFormDefinition, field: SourceFieldDefinition, draft: SourceDraft): boolean {
  if (definition.type !== "github") return true;
  const targetType = draft.type;
  if (field.name === "username") return targetType === "user_events";
  if (field.name === "owner" || field.name === "repo") return targetType === "repo_releases";
  return true;
}

function configFrom(definition: SourceFormDefinition, draft: SourceDraft): Record<string, unknown> {
  const config: Record<string, unknown> = {};
  for (const field of definition.fields) {
    if (!fieldIsVisible(definition, field, draft)) continue;
    const value = draft[field.name];
    if (field.input_type === "toggle") {
      config[field.name] = value === true;
    } else if (field.input_type === "string_list") {
      const values = uniqueStrings(typeof value === "string" ? value : "");
      if (field.required || values.length > 0 || Array.isArray(field.default)) config[field.name] = values;
    } else if (field.input_type === "number") {
      const text = typeof value === "string" ? value.trim() : "";
      if (text || field.required) config[field.name] = text ? Number(text) : null;
    } else {
      const text = typeof value === "string" ? value.trim() : "";
      if (text || field.required || field.input_type === "select") config[field.name] = text;
    }
  }
  return config;
}

function writeRequest(definition: SourceFormDefinition, draft: SourceDraft): SourceWriteRequest {
  const enabled = draft.enabled === true;
  const config = configFrom(definition, draft);
  if (definition.fields.some((field) => field.name === "enabled")) config.enabled = enabled;
  return { source_type: definition.type, enabled, config };
}

function validationErrors(definition: SourceFormDefinition, draft: SourceDraft): FieldErrors {
  const errors: FieldErrors = {};
  for (const field of definition.fields) {
    if (!fieldIsVisible(definition, field, draft)) continue;
    const value = draft[field.name];
    const text = typeof value === "string" ? value.trim() : "";
    const list = field.input_type === "string_list" ? uniqueStrings(text) : [];
    const empty = field.input_type === "string_list" ? list.length === 0 : text.length === 0;
    if (field.required && field.input_type !== "toggle" && empty) {
      errors[field.name] = "Заполните поле";
      continue;
    }
    if (empty) continue;
    if (field.input_type === "number") {
      const number = Number(text);
      if (!text || !Number.isFinite(number)) errors[field.name] = "Укажите число";
      else if (field.constraints.min !== undefined && number < field.constraints.min) {
        errors[field.name] = `Не меньше ${field.constraints.min}`;
      } else if (field.constraints.max !== undefined && number > field.constraints.max) {
        errors[field.name] = `Не больше ${field.constraints.max}`;
      }
      continue;
    }
    const length = field.input_type === "string_list" ? list.length : text.length;
    if (field.constraints.min_length !== undefined && length < field.constraints.min_length) {
      errors[field.name] = `Минимум ${field.constraints.min_length}`;
    } else if (field.constraints.max_length !== undefined && length > field.constraints.max_length) {
      errors[field.name] = `Не более ${field.constraints.max_length}`;
    } else if (
      field.input_type === "string_list"
      && field.constraints.item_max_length !== undefined
      && list.some((item) => item.length > field.constraints.item_max_length!)
    ) {
      errors[field.name] = `Каждое значение — не более ${field.constraints.item_max_length}`;
    }
  }
  return errors;
}

function sameValue(left: unknown, right: unknown): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

function canonicalConfigValue(sourceType: string, fieldName: string, value: unknown): unknown {
  if (Array.isArray(value)) {
    const normalized = value
      .filter((item): item is string => typeof item === "string")
      .map((item) => item.trim())
      .filter(Boolean)
      .map((item) => {
        if (sourceType === "openbb" && fieldName === "symbols") return item.toUpperCase();
        if (sourceType === "twitter" && fieldName === "users") return item.replace(/^@/, "");
        return item;
      });
    return [...new Set(normalized)];
  }
  if (typeof value !== "string") return value;
  const text = value.trim();
  if (sourceType === "telegram" && fieldName === "channel") return text.replace(/^@/, "");
  if (sourceType === "reddit" && fieldName === "subreddit") return text.replace(/^r\//, "");
  if (sourceType === "reddit" && fieldName === "username") return text.replace(/^u\//, "");
  if (sourceType === "google_news" && fieldName === "language") return text.toLowerCase();
  if (sourceType === "google_news" && fieldName === "country") return text.toUpperCase();
  if (sourceType === "rss" && fieldName === "url") {
    try {
      return new URL(text).toString();
    } catch {
      return text;
    }
  }
  return text;
}

function responseMatches(response: SourceResponse, submitted: SourceWriteRequest): boolean {
  if (response.source_type !== submitted.source_type || response.enabled !== submitted.enabled) return false;
  return Object.entries(submitted.config).every(([key, value]) => sameValue(
    canonicalConfigValue(submitted.source_type, key, response.config[key]),
    canonicalConfigValue(submitted.source_type, key, value),
  ));
}

function messageFor(error: unknown): string {
  return error instanceof ApiError ? error.message : "Не удалось выполнить запрос.";
}

function partitionServerErrors(definition: SourceFormDefinition, fields: FieldErrors): {
  fieldErrors: FieldErrors;
  formErrors: FormError[];
  hasAdvancedError: boolean;
} {
  const definitions = new Map(definition.fields.map((field) => [field.name, field]));
  const fieldErrors: FieldErrors = {};
  const formErrors: FormError[] = [];
  const labels: Record<string, string> = {
    config: "Настройки источника",
    source_type: "Тип источника",
    request: "Запрос",
    root: "Форма",
    __root__: "Форма",
  };
  let hasAdvancedError = false;
  for (const [key, message] of Object.entries(fields)) {
    const candidate = key.startsWith("config.") ? key.slice("config.".length) : key;
    const field = definitions.get(candidate);
    if (field) {
      fieldErrors[field.name] = message;
      if (field.advanced) hasAdvancedError = true;
    } else {
      formErrors.push({ key, label: labels[key] ?? "Ошибка формы", message });
    }
  }
  return { fieldErrors, formErrors, hasAdvancedError };
}

export function SourceEditor({
  definition,
  reportId,
  source = null,
  knownSourceIds = EMPTY_SOURCE_IDS,
  onSaved,
  onCancel,
  onDirtyChange,
  onBusyChange,
  listMutationLock,
  suspended = false,
}: SourceEditorProps) {
  const idPrefix = useId();
  const [serverSource, setServerSource] = useState<SourceResponse | null>(source);
  const [draft, setDraft] = useState<SourceDraft>(() => draftFrom(definition, source));
  const [snapshot, setSnapshot] = useState<SourceDraft>(() => draftFrom(definition, source));
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [serverErrors, setServerErrors] = useState<FieldErrors>({});
  const [formErrors, setFormErrors] = useState<FormError[]>([]);
  const [touched, setTouched] = useState<Record<string, boolean>>({});
  const [attempted, setAttempted] = useState(false);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [createUncertain, setCreateUncertain] = useState(false);
  const localMutationLock = useRef(false);
  const mutationLock = listMutationLock ?? localMutationLock;
  const suspendedRef = useRef(suspended);
  const reconciliationLock = useRef(false);
  const uncertainPayload = useRef<SourceWriteRequest | null>(null);
  const generation = useRef(0);
  const mounted = useRef(true);
  const incomingFingerprint = JSON.stringify([definition, source, reportId]);
  const previousFingerprint = useRef(incomingFingerprint);
  suspendedRef.current = suspended;

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      onBusyChange?.(false);
    };
  }, [onBusyChange]);

  useEffect(() => {
    if (previousFingerprint.current === incomingFingerprint) return;
    previousFingerprint.current = incomingFingerprint;
    generation.current += 1;
    const next = draftFrom(definition, source);
    setServerSource(source);
    setDraft(next);
    setSnapshot(next);
    setAdvancedOpen(false);
    setServerErrors({});
    setFormErrors([]);
    setTouched({});
    setAttempted(false);
    setNotice(null);
    setCreateUncertain(false);
    uncertainPayload.current = null;
  }, [definition, incomingFingerprint, reportId, source]);

  const clientErrors = useMemo(() => validationErrors(definition, draft), [definition, draft]);
  const visibleErrors = useMemo(() => {
    const visible: FieldErrors = {};
    for (const [fieldName, message] of Object.entries(clientErrors)) {
      if (attempted || touched[fieldName]) visible[fieldName] = message;
    }
    return { ...visible, ...serverErrors };
  }, [attempted, clientErrors, serverErrors, touched]);
  const valid = Object.keys(clientErrors).length === 0;
  const changed = !sameValue(writeRequest(definition, snapshot), writeRequest(definition, draft));
  const dirty = !serverSource || changed;

  useEffect(() => {
    onDirtyChange?.(changed);
  }, [changed, onDirtyChange]);

  const update = useCallback((fieldName: string, value: DynamicFieldValue) => {
    setDraft((current) => ({ ...current, [fieldName]: value }));
    setTouched((current) => ({ ...current, [fieldName]: true }));
    setServerErrors((current) => {
      if (!(fieldName in current)) return current;
      const next = { ...current };
      delete next[fieldName];
      return next;
    });
    setFormErrors([]);
    setNotice((current) => current?.action === "reconcile-create" ? current : null);
  }, []);

  const adopt = useCallback((saved: SourceResponse, requestGeneration: number) => {
    if (!mounted.current || generation.current !== requestGeneration) return;
    const next = draftFrom(definition, saved);
    setServerSource(saved);
    setDraft(next);
    setSnapshot(next);
    setServerErrors({});
    setFormErrors([]);
    setTouched({});
    setAttempted(false);
    setCreateUncertain(false);
    uncertainPayload.current = null;
    setNotice({ kind: "success", text: "Сохранено" });
    onSaved(saved);
  }, [definition, onSaved]);

  const reconcile = useCallback(async (payload: SourceWriteRequest, requestGeneration: number): Promise<boolean> => {
    try {
      const listed = await api.request<SourceResponse[]>(`/api/v1/reports/${reportId}/sources`);
      if (!mounted.current || generation.current !== requestGeneration) return false;
      const knownIds = new Set(knownSourceIds);
      const match = serverSource
        ? listed.find((item) => item.id === serverSource.id && responseMatches(item, payload))
        : listed.find((item) => !knownIds.has(item.id) && responseMatches(item, payload));
      if (match) {
        adopt(match, requestGeneration);
        return true;
      }
    } catch {
      // The explicit retry remains available and never duplicates a create.
    }
    return false;
  }, [adopt, knownSourceIds, reportId, serverSource]);

  const save = useCallback(async () => {
    setAttempted(true);
    if (!valid || !dirty || saving || createUncertain || mutationLock.current || suspendedRef.current) return;
    mutationLock.current = true;
    onBusyChange?.(true);
    const requestGeneration = generation.current;
    const payload = {
      ...writeRequest(definition, draft),
      source_type: serverSource?.source_type ?? definition.type,
    };
    setSaving(true);
    setServerErrors({});
    setFormErrors([]);
    setNotice(null);
    try {
      const saved = await api.request<SourceResponse>(
        serverSource ? `/api/v1/sources/${serverSource.id}` : `/api/v1/reports/${reportId}/sources`,
        { method: serverSource ? "PATCH" : "POST", body: JSON.stringify(payload) },
      );
      adopt(saved, requestGeneration);
    } catch (error) {
      if (!mounted.current || generation.current !== requestGeneration) return;
      if (error instanceof ApiError && error.status === 422 && error.fields) {
        const partitioned = partitionServerErrors(definition, error.fields);
        setServerErrors(partitioned.fieldErrors);
        setFormErrors(partitioned.formErrors);
        if (partitioned.hasAdvancedError) setAdvancedOpen(true);
      }
      if (error instanceof ApiError && error.status === 0 && !serverSource) {
        uncertainPayload.current = payload;
        setCreateUncertain(true);
        setNotice({
          kind: "error",
          text: "Создание могло завершиться. Не создавайте источник повторно — сначала проверьте результат.",
          action: "reconcile-create",
        });
        await reconcile(payload, requestGeneration);
      } else {
        setNotice({ kind: "error", text: messageFor(error), action: "save" });
        if (error instanceof ApiError && error.status === 0) await reconcile(payload, requestGeneration);
      }
    } finally {
      mutationLock.current = false;
      if (mounted.current && generation.current === requestGeneration) setSaving(false);
      onBusyChange?.(uncertainPayload.current !== null);
    }
  }, [adopt, createUncertain, definition, dirty, draft, mutationLock, onBusyChange, reconcile, reportId, saving, serverSource, valid]);

  useEffect(() => telegram.bindMainButton({
    text: "Сохранить источник",
    enabled: valid && dirty && !saving && !createUncertain && !suspended,
    busy: saving,
    onClick: save,
  }, 20), [createUncertain, dirty, save, saving, suspended, valid]);

  useEffect(() => telegram.bindClosingConfirmation(changed), [changed]);

  const retryReconciliation = useCallback(async () => {
    const payload = uncertainPayload.current;
    if (!payload || mutationLock.current || reconciliationLock.current || suspendedRef.current) return;
    mutationLock.current = true;
    reconciliationLock.current = true;
    onBusyChange?.(true);
    try {
      const matched = await reconcile(payload, generation.current);
      if (!matched && mounted.current) {
        setNotice({
          kind: "error",
          text: "Не удалось подтвердить создание. Проверьте результат ещё раз.",
          action: "reconcile-create",
        });
      }
    } finally {
      reconciliationLock.current = false;
      mutationLock.current = false;
      onBusyChange?.(uncertainPayload.current !== null);
    }
  }, [mutationLock, onBusyChange, reconcile]);

  const fields = definition.fields.filter((field) => (
    (!field.advanced || advancedOpen) && fieldIsVisible(definition, field, draft)
  ));
  const hasAdvanced = definition.fields.some((field) => field.advanced);

  return (
    <form className="source-editor" noValidate onSubmit={(event) => { event.preventDefault(); void save(); }}>
      <div className="source-editor__heading">
        <div>
          <span className="source-editor__eyebrow">{serverSource ? "Редактирование" : "Новый источник"}</span>
          <h3>{serverSource?.display_name ?? definition.label}</h3>
        </div>
        <span className="source-type-pill">{definition.label}</span>
      </div>

      <div className="field-grid source-field-grid">
        {fields.map((field) => (
          <DynamicField
            key={field.name}
            id={`${idPrefix}-${field.name}`}
            field={field}
            value={draft[field.name] ?? (field.input_type === "toggle" ? false : "")}
            error={visibleErrors[field.name]}
            disabled={saving || createUncertain || suspended}
            onChange={(value) => update(field.name, value)}
          />
        ))}
      </div>

      {hasAdvanced ? (
        <button
          aria-expanded={advancedOpen}
          className="button button--secondary source-editor__advanced"
          disabled={saving || createUncertain || suspended}
          type="button"
          onClick={() => setAdvancedOpen((current) => !current)}
        >
          {advancedOpen ? "Скрыть расширенные настройки" : "Расширенные настройки"}
        </button>
      ) : null}

      {formErrors.length > 0 ? (
        <div aria-label="Ошибки формы источника" className="source-form-errors" role="alert">
          <strong>Проверьте настройки источника</strong>
          <ul>
            {formErrors.map((error) => (
              <li key={error.key}><span>{error.label}:</span> {error.message}</li>
            ))}
          </ul>
        </div>
      ) : null}

      {notice ? (
        <div className={`notice notice--${notice.kind}`} role={notice.kind === "error" ? "alert" : "status"}>
          <span>{notice.text}</span>
          {notice.action === "save" ? <button type="button" disabled={saving || suspended} onClick={() => void save()}>Повторить</button> : null}
          {notice.action === "reconcile-create" ? <button disabled={suspended} type="button" onClick={() => void retryReconciliation()}>Проверить ещё раз</button> : null}
        </div>
      ) : null}

      <div className="editor-actions">
        <button className="button button--primary" disabled={!valid || !dirty || saving || createUncertain || suspended} type="submit">
          {saving ? "Сохраняем…" : "Сохранить"}
        </button>
        {onCancel ? <button className="button button--secondary" disabled={saving || createUncertain || suspended} type="button" onClick={onCancel}>Отмена</button> : null}
      </div>
    </form>
  );
}
