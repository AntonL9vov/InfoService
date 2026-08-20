import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { ApiError, api } from "../../api";
import { CollapsibleSection } from "../../components/CollapsibleSection";
import { ConfirmSheet } from "../../components/ConfirmSheet";
import { FieldError } from "../../components/FieldError";
import { telegram } from "../../telegram";
import type { SourceFormDefinition } from "../../types";
import { SourceList } from "../sources/SourceList";

export type ScheduleKind = "daily" | "weekdays" | "weekly" | "cron";

export type ReportDraft = {
  name: string;
  enabled: boolean;
  language: "ru" | "en";
  lookback_hours: number;
  ai_score_threshold: number;
  max_items: number;
  min_items: number;
  categories: string[];
  exclusions: string[];
  custom_instruction: string | null;
  schedule_kind: ScheduleKind;
  schedule_value: string;
  timezone: string;
};

export type ReportResponse = Omit<ReportDraft, "timezone"> & {
  id: string;
  timezone: string | null;
  next_run_at: string | null;
};

type ReportDefaults = Pick<ReportDraft, "language" | "timezone">;

type ReportEditorProps = {
  report: ReportResponse | null;
  defaults?: ReportDefaults;
  scheduleKinds?: ScheduleKind[];
  sourceForms?: readonly SourceFormDefinition[];
  knownReportIds?: readonly string[];
  onSaved: (report: ReportResponse) => void;
  onDeleted?: (reportId: string) => void;
  onBusyChange?: (busy: boolean) => void;
  onSourceCountChange?: (count: number) => void;
};

type FieldErrors = Partial<Record<keyof ReportDraft, string>>;
type TouchedFields = Partial<Record<keyof ReportDraft, boolean>>;
type NoticeAction = "save" | "reconcile-create" | "reconfirm-delete";
type Notice = { kind: "error" | "success"; text: string; action?: NoticeAction };

const DEFAULT_SCHEDULE_KINDS: ScheduleKind[] = ["daily", "weekdays", "weekly", "cron"];
const EMPTY_REPORT_IDS: readonly string[] = [];
const EMPTY_SOURCE_FORMS: readonly SourceFormDefinition[] = [];
const TIME_PATTERN = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
const WEEKLY_PATTERN = /^(?:mon|tue|wed|thu|fri|sat|sun) (?:[01]\d|2[0-3]):[0-5]\d$/;
const CRON_RANGES = [
  [0, 59, []],
  [0, 23, []],
  [1, 31, []],
  [1, 12, ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"]],
  [0, 7, ["sun", "mon", "tue", "wed", "thu", "fri", "sat"]],
] as const;

const scheduleLabels: Record<ScheduleKind, string> = {
  daily: "Каждый день",
  weekdays: "По будням",
  weekly: "Раз в неделю",
  cron: "Cron",
};

const weekdayLabels = [
  ["mon", "Понедельник"],
  ["tue", "Вторник"],
  ["wed", "Среда"],
  ["thu", "Четверг"],
  ["fri", "Пятница"],
  ["sat", "Суббота"],
  ["sun", "Воскресенье"],
] as const;

function defaultDraft(defaults?: ReportDefaults): ReportDraft {
  return {
    name: "",
    enabled: true,
    language: defaults?.language ?? "ru",
    lookback_hours: 24,
    ai_score_threshold: 7,
    max_items: 10,
    min_items: 3,
    categories: [],
    exclusions: [],
    custom_instruction: null,
    schedule_kind: "daily",
    schedule_value: "09:00",
    timezone: defaults?.timezone ?? "Europe/Moscow",
  };
}

function draftFromReport(report: ReportResponse, fallbackTimezone?: string): ReportDraft {
  const { id: _id, next_run_at: _nextRunAt, ...draft } = report;
  return {
    ...draft,
    timezone: report.timezone ?? fallbackTimezone ?? "UTC",
    categories: [...draft.categories],
    exclusions: [...draft.exclusions],
  };
}

function normalizeDraft(draft: ReportDraft): ReportDraft {
  return {
    ...draft,
    name: draft.name.trim(),
    categories: uniqueStrings(draft.categories),
    exclusions: uniqueStrings(draft.exclusions),
    custom_instruction: draft.custom_instruction?.trim() || null,
    schedule_value: draft.schedule_value.trim(),
    timezone: draft.timezone.trim(),
  };
}

function uniqueStrings(values: string[]): string[] {
  return [...new Set(values.map((value) => value.trim()).filter(Boolean))];
}

function parseList(value: string): string[] {
  return uniqueStrings(value.split(/[\n,]/));
}

function sameValue(left: unknown, right: unknown): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

function validCronValue(value: string, min: number, max: number, names: readonly string[]): boolean {
  if (names.includes(value.toLowerCase())) return true;
  if (!/^\d+$/.test(value)) return false;
  const parsed = Number(value);
  return parsed >= min && parsed <= max;
}

function validCronField(field: string, min: number, max: number, names: readonly string[]): boolean {
  return field.split(",").every((part) => {
    const [range, step, extra] = part.split("/");
    if (extra !== undefined || (step !== undefined && (!/^\d+$/.test(step) || Number(step) < 1))) return false;
    if (range === "*") return true;
    const [start, end, extraRange] = range.split("-");
    if (extraRange !== undefined || !validCronValue(start, min, max, names)) return false;
    if (end === undefined) return true;
    return validCronValue(end, min, max, names) && (
      names.length > 0 || Number(start) <= Number(end)
    );
  });
}

function validHourlyCron(value: string): boolean {
  const fields = value.trim().split(/\s+/);
  if (fields.length !== CRON_RANGES.length) return false;
  // More than one minute value per hour can create sub-hourly runs. A single
  // concrete minute keeps every accepted expression at the backend minimum.
  if (!/^\d+$/.test(fields[0]) || Number(fields[0]) > 59) return false;
  return fields.every((field, index) => {
    const [min, max, names] = CRON_RANGES[index];
    return validCronField(field, min, max, names);
  });
}

function validTimeZone(value: string): boolean {
  const timezone = value.trim();
  if (!timezone || timezone.length > 64 || timezone.startsWith(".") || timezone.startsWith("/") || timezone.includes("\\")) {
    return false;
  }
  const intlWithSupportedValues = Intl as typeof Intl & {
    supportedValuesOf?: (key: "timeZone") => string[];
  };
  if (intlWithSupportedValues.supportedValuesOf?.("timeZone").includes(timezone)) return true;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: timezone }).format(0);
    return true;
  } catch {
    return false;
  }
}

function validate(draft: ReportDraft): FieldErrors {
  const errors: FieldErrors = {};
  if (!draft.name.trim()) errors.name = "Введите название";
  else if (draft.name.trim().length > 255) errors.name = "Не более 255 символов";
  if (!Number.isInteger(draft.lookback_hours) || draft.lookback_hours < 1) {
    errors.lookback_hours = "Укажите целое число от 1";
  }
  if (!Number.isFinite(draft.ai_score_threshold) || draft.ai_score_threshold < 0 || draft.ai_score_threshold > 10) {
    errors.ai_score_threshold = "Укажите число от 0 до 10";
  }
  if (!Number.isInteger(draft.max_items) || draft.max_items < 1 || draft.max_items > 30) {
    errors.max_items = "Укажите целое число от 1 до 30";
  }
  if (!Number.isInteger(draft.min_items) || draft.min_items < 0 || draft.min_items > 30) {
    errors.min_items = "Укажите целое число от 0 до 30";
  } else if (Number.isInteger(draft.max_items) && draft.min_items > draft.max_items) {
    errors.min_items = "Не больше максимума материалов";
  }
  if ((draft.custom_instruction?.length ?? 0) > 2000) {
    errors.custom_instruction = "Не более 2000 символов";
  }
  for (const field of ["categories", "exclusions"] as const) {
    if (draft[field].length > 50) errors[field] = "Не более 50 значений";
    else if (draft[field].some((value) => value.length > 255)) {
      errors[field] = "Каждое значение — не более 255 символов";
    }
  }
  if (!validTimeZone(draft.timezone)) {
    errors.timezone = "Укажите корректный часовой пояс IANA";
  }
  const scheduleValue = draft.schedule_value.trim();
  if (
    ((draft.schedule_kind === "daily" || draft.schedule_kind === "weekdays") && !TIME_PATTERN.test(scheduleValue)) ||
    (draft.schedule_kind === "weekly" && !WEEKLY_PATTERN.test(scheduleValue)) ||
    (draft.schedule_kind === "cron" && !validHourlyCron(scheduleValue))
  ) {
    errors.schedule_value = "Проверьте расписание";
  }
  return errors;
}

function patchPayload(snapshot: ReportDraft, draft: ReportDraft): Partial<ReportDraft> {
  const normalizedSnapshot = normalizeDraft(snapshot);
  const normalizedDraft = normalizeDraft(draft);
  const payload: Partial<ReportDraft> = {};
  (Object.keys(normalizedDraft) as (keyof ReportDraft)[]).forEach((key) => {
    if (!sameValue(normalizedDraft[key], normalizedSnapshot[key])) {
      Object.assign(payload, { [key]: normalizedDraft[key] });
    }
  });
  return payload;
}

function errorMessage(error: unknown): string {
  return error instanceof ApiError ? error.message : "Не удалось выполнить запрос.";
}

function localizedDate(value: string | null): string {
  if (!value) return "Не запланирован";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "Не запланирован";
  return new Intl.DateTimeFormat("ru-RU", {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(date);
}

function initialState(report: ReportResponse | null, defaults?: ReportDefaults) {
  const draft = report ? draftFromReport(report, defaults?.timezone) : defaultDraft(defaults);
  return { draft, snapshot: draft };
}

function numericTextFromDraft(draft: ReportDraft) {
  return {
    lookback_hours: String(draft.lookback_hours),
    ai_score_threshold: String(draft.ai_score_threshold),
    max_items: String(draft.max_items),
    min_items: String(draft.min_items),
  };
}

export function ReportEditor({
  report,
  defaults,
  scheduleKinds = DEFAULT_SCHEDULE_KINDS,
  sourceForms = EMPTY_SOURCE_FORMS,
  knownReportIds = EMPTY_REPORT_IDS,
  onSaved,
  onDeleted,
  onBusyChange,
  onSourceCountChange,
}: ReportEditorProps) {
  const initial = useMemo(() => initialState(report, defaults), []);
  const [draft, setDraft] = useState<ReportDraft>(initial.draft);
  const [snapshot, setSnapshot] = useState<ReportDraft>(initial.snapshot);
  const [categoriesText, setCategoriesText] = useState(initial.draft.categories.join(", "));
  const [exclusionsText, setExclusionsText] = useState(initial.draft.exclusions.join(", "));
  const [numericText, setNumericText] = useState(() => numericTextFromDraft(initial.draft));
  const [serverReport, setServerReport] = useState<ReportResponse | null>(report);
  const [serverErrors, setServerErrors] = useState<FieldErrors>({});
  const [touched, setTouched] = useState<TouchedFields>({});
  const [attempted, setAttempted] = useState(false);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [sourceBusy, setSourceBusy] = useState(false);
  const [createUncertain, setCreateUncertain] = useState(false);
  const incomingFingerprint = useRef(JSON.stringify(report));
  const adoptedFingerprint = useRef<string | null>(null);
  const mutationLock = useRef<"save" | "delete" | null>(null);
  const sourceBusyRef = useRef(false);
  const reconciliationLock = useRef(false);
  const uncertainCreateDraft = useRef<ReportDraft | null>(null);

  useEffect(() => () => onBusyChange?.(false), [onBusyChange]);

  useEffect(() => {
    const fingerprint = JSON.stringify(report);
    if (fingerprint === incomingFingerprint.current) return;
    incomingFingerprint.current = fingerprint;
    if (fingerprint === adoptedFingerprint.current) {
      adoptedFingerprint.current = null;
      return;
    }
    const next = initialState(report, defaults);
    setDraft(next.draft);
    setSnapshot(next.snapshot);
    setCategoriesText(next.draft.categories.join(", "));
    setExclusionsText(next.draft.exclusions.join(", "));
    setNumericText(numericTextFromDraft(next.draft));
    setServerReport(report);
    setServerErrors({});
    setTouched({});
    setAttempted(false);
    setNotice(null);
    setCreateUncertain(false);
    uncertainCreateDraft.current = null;
  }, [defaults, report]);

  const clientErrors = validate(draft);
  const visibleErrors = useMemo(() => {
    const visible: FieldErrors = { ...serverErrors };
    (Object.keys(clientErrors) as (keyof ReportDraft)[]).forEach((key) => {
      if (attempted || touched[key]) visible[key] = clientErrors[key];
    });
    return visible;
  }, [attempted, clientErrors, serverErrors, touched]);
  const valid = Object.keys(clientErrors).length === 0;
  const dirty = Object.keys(patchPayload(snapshot, draft)).length > 0;

  const clearTransientNotice = useCallback(() => {
    setNotice((current) => (
      current?.action === "reconcile-create" && uncertainCreateDraft.current
        ? current
        : null
    ));
  }, []);

  const update = useCallback(<K extends keyof ReportDraft>(key: K, value: ReportDraft[K]) => {
    setDraft((current) => ({ ...current, [key]: value }));
    setTouched((current) => ({ ...current, [key]: true }));
    setServerErrors((current) => {
      const next = { ...current };
      delete next[key];
      return next;
    });
    clearTransientNotice();
  }, [clearTransientNotice]);

  const adoptSaved = useCallback((saved: ReportResponse) => {
    adoptedFingerprint.current = JSON.stringify(saved);
    const savedDraft = draftFromReport(saved, defaults?.timezone);
    setDraft(savedDraft);
    setSnapshot(savedDraft);
    setCategoriesText(savedDraft.categories.join(", "));
    setExclusionsText(savedDraft.exclusions.join(", "));
    setNumericText(numericTextFromDraft(savedDraft));
    setServerReport(saved);
    setTouched({});
    setAttempted(false);
    setCreateUncertain(false);
    uncertainCreateDraft.current = null;
    setNotice({ kind: "success", text: "Сохранено" });
    telegram.haptic("success");
    onSaved(saved);
  }, [defaults?.timezone, onSaved]);

  const reconcileAfterNetworkFailure = useCallback(async (submitted: ReportDraft) => {
    if (!serverReport) return;
    try {
      const fetched = await api.request<ReportResponse>(`/api/v1/reports/${serverReport.id}`);
      const fetchedDraft = draftFromReport(fetched, defaults?.timezone);
      setSnapshot(fetchedDraft);
      setServerReport(fetched);
      if (sameValue(normalizeDraft(fetchedDraft), normalizeDraft(submitted))) {
        adoptSaved(fetched);
      }
    } catch {
      // The original error remains actionable; a failed reconciliation adds no second error.
    }
  }, [adoptSaved, defaults?.timezone, serverReport]);

  const reconcileCreatedAfterNetworkFailure = useCallback(async (submitted: ReportDraft): Promise<boolean> => {
    try {
      const bootstrap = await api.request<{ reports: Array<{ id: string }> }>("/api/v1/bootstrap");
      const known = new Set(knownReportIds);
      const candidates = bootstrap.reports.filter((item) => !known.has(item.id));
      for (const candidate of candidates) {
        try {
          const fetched = await api.request<ReportResponse>(`/api/v1/reports/${candidate.id}`);
          if (sameValue(normalizeDraft(draftFromReport(fetched, defaults?.timezone)), normalizeDraft(submitted))) {
            adoptSaved(fetched);
            return true;
          }
        } catch {
          // Continue checking other newly visible owned reports.
        }
      }
    } catch {
      // The explicit reconciliation action remains safe to retry.
    }
    return false;
  }, [adoptSaved, defaults?.timezone, knownReportIds]);

  const retryCreateReconciliation = useCallback(async () => {
    const submitted = uncertainCreateDraft.current;
    if (!submitted || reconciliationLock.current || mutationLock.current || sourceBusyRef.current) return;
    reconciliationLock.current = true;
    onBusyChange?.(true);
    try {
      const reconciled = await reconcileCreatedAfterNetworkFailure(submitted);
      if (!reconciled) {
        setNotice({
          kind: "error",
          text: "Не удалось подтвердить создание. Не создавайте отчёт повторно — сначала проверьте результат.",
          action: "reconcile-create",
        });
      }
    } finally {
      reconciliationLock.current = false;
      onBusyChange?.(uncertainCreateDraft.current !== null);
    }
  }, [onBusyChange, reconcileCreatedAfterNetworkFailure]);

  const save = useCallback(async () => {
    setAttempted(true);
    if (!valid || !dirty || saving || deleting || confirmDelete || createUncertain || uncertainCreateDraft.current || mutationLock.current || sourceBusyRef.current) return;
    mutationLock.current = "save";
    onBusyChange?.(true);
    const submitted = normalizeDraft(draft);
    const payload = serverReport ? patchPayload(snapshot, submitted) : submitted;
    setSaving(true);
    setServerErrors({});
    setNotice(null);
    try {
      const saved = await api.request<ReportResponse>(
        serverReport ? `/api/v1/reports/${serverReport.id}` : "/api/v1/reports",
        {
          method: serverReport ? "PATCH" : "POST",
          body: JSON.stringify(payload),
        },
      );
      adoptSaved(saved);
    } catch (error) {
      if (error instanceof ApiError && error.status === 422 && error.fields) {
        setServerErrors(error.fields as FieldErrors);
      }
      if (error instanceof ApiError && error.status === 0) {
        if (serverReport) {
          setNotice({ kind: "error", text: errorMessage(error), action: "save" });
          await reconcileAfterNetworkFailure(submitted);
        } else {
          uncertainCreateDraft.current = submitted;
          setCreateUncertain(true);
          setNotice({
            kind: "error",
            text: "Создание могло завершиться. Не создавайте отчёт повторно — сначала проверьте результат.",
            action: "reconcile-create",
          });
          await reconcileCreatedAfterNetworkFailure(submitted);
        }
      } else {
        setNotice({ kind: "error", text: errorMessage(error), action: "save" });
      }
    } finally {
      if (mutationLock.current === "save") mutationLock.current = null;
      setSaving(false);
      onBusyChange?.(uncertainCreateDraft.current !== null);
    }
  }, [adoptSaved, confirmDelete, createUncertain, deleting, dirty, draft, onBusyChange, reconcileAfterNetworkFailure, reconcileCreatedAfterNetworkFailure, saving, serverReport, snapshot, valid]);

  useEffect(() => telegram.bindMainButton({
    text: "Сохранить",
    enabled: valid && dirty && !saving && !deleting && !confirmDelete && !createUncertain && !sourceBusy,
    busy: saving,
    onClick: save,
  }, 10), [confirmDelete, createUncertain, deleting, dirty, save, saving, sourceBusy, valid]);

  useEffect(() => telegram.bindClosingConfirmation(dirty), [dirty]);

  const remove = useCallback(async () => {
    if (!serverReport || deleting || saving || mutationLock.current || sourceBusyRef.current) return;
    mutationLock.current = "delete";
    onBusyChange?.(true);
    setDeleting(true);
    setNotice(null);
    try {
      await api.request<void>(`/api/v1/reports/${serverReport.id}`, { method: "DELETE" });
      setConfirmDelete(false);
      onDeleted?.(serverReport.id);
    } catch (error) {
      if (error instanceof ApiError && error.status === 0) {
        try {
          await api.request<ReportResponse>(`/api/v1/reports/${serverReport.id}`);
        } catch (refetchError) {
          if (refetchError instanceof ApiError && refetchError.status === 404) {
            setConfirmDelete(false);
            onDeleted?.(serverReport.id);
            return;
          }
        }
      }
      setConfirmDelete(false);
      setNotice({ kind: "error", text: errorMessage(error), action: "reconfirm-delete" });
    } finally {
      if (mutationLock.current === "delete") mutationLock.current = null;
      setDeleting(false);
      onBusyChange?.(false);
    }
  }, [deleting, onBusyChange, onDeleted, saving, serverReport]);

  const fieldProps = (key: keyof ReportDraft) => ({
    "aria-describedby": visibleErrors[key] ? `${key}-error` : undefined,
    "aria-invalid": visibleErrors[key] ? true : undefined,
    disabled: saving || createUncertain,
  });

  const handleSourceBusyChange = useCallback((busy: boolean) => {
    sourceBusyRef.current = busy;
    setSourceBusy(busy);
    onBusyChange?.(busy);
  }, [onBusyChange]);

  const [openSection, setOpenSection] = useState<string | null>(report ? null : "general");
  const toggleSection = (id: string) => {
    setOpenSection((current) => (current === id ? null : id));
    telegram.haptic("selection");
  };
  const sectionHasError = (keys: (keyof ReportDraft)[]) => keys.some((key) => visibleErrors[key]);

  const [weeklyDay = "mon", weeklyTime = "09:00"] = draft.schedule_value.split(" ");
  const changeScheduleKind = (kind: ScheduleKind) => {
    const value = kind === "weekly" ? "mon 09:00" : kind === "cron" ? "0 9 * * *" : "09:00";
    setDraft((current) => ({ ...current, schedule_kind: kind, schedule_value: value }));
    setTouched((current) => ({ ...current, schedule_kind: true, schedule_value: true }));
    setServerErrors((current) => {
      const next = { ...current };
      delete next.schedule_kind;
      delete next.schedule_value;
      return next;
    });
    clearTransientNotice();
  };

  const selectionSummary = `порог ${numericText.ai_score_threshold || "?"} · ${numericText.min_items || "0"}–${numericText.max_items || "?"} материалов`;
  const scheduleSummary = `${scheduleLabels[draft.schedule_kind]} · ${draft.schedule_value}${draft.enabled ? "" : " · выключен"}`;

  return (
    <>
      {serverReport ? (
        <div className="report-summary">
          <div className="report-summary__topline">
            <h2>{draft.name || serverReport.name}</h2>
            <span className={`status-pill ${draft.enabled ? "status-pill--enabled" : "status-pill--paused"}`}>
              <span aria-hidden="true" />
              {draft.enabled ? "Включён" : "Выключен"}
            </span>
          </div>
          <p className="report-summary__meta">Следующий запуск: {localizedDate(serverReport.next_run_at)}</p>
        </div>
      ) : null}
      <form className="report-editor" onSubmit={(event) => { event.preventDefault(); void save(); }} noValidate>
      <CollapsibleSection
        icon="📝"
        id="general"
        title="Основное"
        summary={`${draft.language === "ru" ? "Русский" : "English"} · период ${numericText.lookback_hours || "?"} ч`}
        error={sectionHasError(["name", "lookback_hours"])}
        open={openSection === "general"}
        onToggle={() => toggleSection("general")}
      >
        <div className="field">
          <label htmlFor="report-name">Название</label>
          <input id="report-name" {...fieldProps("name")} maxLength={255} value={draft.name} onChange={(event) => update("name", event.currentTarget.value)} />
          <small>Название — это тема отчёта: по ней AI оценивает важность новостей</small>
          <FieldError id="name-error" message={visibleErrors.name} />
        </div>
        <div className="field-grid">
          <div className="field">
            <label htmlFor="report-language">Язык</label>
            <select id="report-language" disabled={saving || createUncertain} value={draft.language} onChange={(event) => update("language", event.currentTarget.value as "ru" | "en")}>
              <option value="ru">Русский</option>
              <option value="en">English</option>
            </select>
          </div>
          <div className="field">
            <label htmlFor="report-lookback">Период, часов</label>
            <input
              id="report-lookback"
              {...fieldProps("lookback_hours")}
              min="1"
              type="number"
              value={numericText.lookback_hours}
              onChange={(event) => {
                const value = event.currentTarget.value;
                setNumericText((current) => ({ ...current, lookback_hours: value }));
                update("lookback_hours", value === "" ? Number.NaN : Number(value));
              }}
            />
            <FieldError id="lookback_hours-error" message={visibleErrors.lookback_hours} />
          </div>
        </div>
      </CollapsibleSection>

      <CollapsibleSection
        icon="🎯"
        id="selection"
        title="Отбор материалов"
        summary={selectionSummary}
        error={sectionHasError(["ai_score_threshold", "max_items", "min_items", "categories", "exclusions"])}
        open={openSection === "selection"}
        onToggle={() => toggleSection("selection")}
      >
        <div className="field-grid">
          <div className="field">
            <label htmlFor="report-score">Минимальная AI-оценка</label>
            <input
              id="report-score"
              {...fieldProps("ai_score_threshold")}
              max="10"
              min="0"
              step="0.5"
              type="number"
              value={numericText.ai_score_threshold}
              onChange={(event) => {
                const value = event.currentTarget.value;
                setNumericText((current) => ({ ...current, ai_score_threshold: value }));
                update("ai_score_threshold", value === "" ? Number.NaN : Number(value));
              }}
            />
            <FieldError id="ai_score_threshold-error" message={visibleErrors.ai_score_threshold} />
          </div>
          <div className="field">
            <label htmlFor="report-max-items">Максимум материалов</label>
            <input
              id="report-max-items"
              {...fieldProps("max_items")}
              max="30"
              min="1"
              type="number"
              value={numericText.max_items}
              onChange={(event) => {
                const value = event.currentTarget.value;
                setNumericText((current) => ({ ...current, max_items: value }));
                update("max_items", value === "" ? Number.NaN : Number(value));
              }}
            />
            <FieldError id="max_items-error" message={visibleErrors.max_items} />
          </div>
          <div className="field">
            <label htmlFor="report-min-items">Минимум материалов</label>
            <input
              id="report-min-items"
              {...fieldProps("min_items")}
              max="30"
              min="0"
              type="number"
              value={numericText.min_items}
              onChange={(event) => {
                const value = event.currentTarget.value;
                setNumericText((current) => ({ ...current, min_items: value }));
                update("min_items", value === "" ? Number.NaN : Number(value));
              }}
            />
            <small>Если порог прошло меньше — отчёт доберёт лучшими из остальных. 0 — выключить.</small>
            <FieldError id="min_items-error" message={visibleErrors.min_items} />
          </div>
        </div>
        <div className="field">
          <label htmlFor="report-categories">Категории</label>
          <textarea
            id="report-categories"
            {...fieldProps("categories")}
            rows={2}
            value={categoriesText}
            onChange={(event) => {
              setCategoriesText(event.currentTarget.value);
              update("categories", parseList(event.currentTarget.value));
            }}
          />
          <small>Через запятую или с новой строки</small>
          <FieldError id="categories-error" message={visibleErrors.categories} />
        </div>
        <div className="field">
          <label htmlFor="report-exclusions">Исключения</label>
          <textarea
            id="report-exclusions"
            {...fieldProps("exclusions")}
            rows={2}
            value={exclusionsText}
            onChange={(event) => {
              setExclusionsText(event.currentTarget.value);
              update("exclusions", parseList(event.currentTarget.value));
            }}
          />
          <small>Темы и слова, которые не должны попасть в отчёт</small>
          <FieldError id="exclusions-error" message={visibleErrors.exclusions} />
        </div>
      </CollapsibleSection>

      <CollapsibleSection
        icon="🤖"
        id="instruction"
        title="Инструкция для AI"
        summary={draft.custom_instruction ? "задана" : "не задана"}
        error={sectionHasError(["custom_instruction"])}
        open={openSection === "instruction"}
        onToggle={() => toggleSection("instruction")}
      >
        <div className="field">
          <label htmlFor="report-instruction">Инструкция для AI</label>
          <textarea id="report-instruction" {...fieldProps("custom_instruction")} maxLength={2000} rows={4} value={draft.custom_instruction ?? ""} onChange={(event) => update("custom_instruction", event.currentTarget.value || null)} />
          <small>Дополнительные пожелания к отбору и стилю, свободным текстом</small>
          <FieldError id="custom_instruction-error" message={visibleErrors.custom_instruction} />
        </div>
      </CollapsibleSection>

      <CollapsibleSection
        icon="🗓️"
        id="schedule"
        title="Расписание"
        summary={scheduleSummary}
        error={sectionHasError(["schedule_kind", "schedule_value", "timezone"])}
        open={openSection === "schedule"}
        onToggle={() => toggleSection("schedule")}
      >
        <div className="toggle-field">
          <label htmlFor="report-enabled">
            <strong>Отчёт включён</strong>
            <small>Отключённый отчёт не запускается по расписанию</small>
          </label>
          <input id="report-enabled" disabled={saving || createUncertain} type="checkbox" checked={draft.enabled} onChange={(event) => update("enabled", event.currentTarget.checked)} />
        </div>
        <div className="field">
          <label htmlFor="report-schedule-kind">Тип расписания</label>
          <select id="report-schedule-kind" {...fieldProps("schedule_kind")} value={draft.schedule_kind} onChange={(event) => changeScheduleKind(event.currentTarget.value as ScheduleKind)}>
            {scheduleKinds.map((kind) => <option key={kind} value={kind}>{scheduleLabels[kind]}</option>)}
          </select>
          <FieldError id="schedule_kind-error" message={visibleErrors.schedule_kind} />
        </div>
        {draft.schedule_kind === "weekly" ? (
          <div className="field-grid">
            <div className="field">
              <label htmlFor="report-weekday">День недели</label>
              <select id="report-weekday" {...fieldProps("schedule_value")} value={weeklyDay} onChange={(event) => update("schedule_value", `${event.currentTarget.value} ${weeklyTime}`)}>
                {weekdayLabels.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
              </select>
            </div>
            <div className="field">
              <label htmlFor="report-weekly-time">Время</label>
              <input id="report-weekly-time" {...fieldProps("schedule_value")} type="time" value={weeklyTime} onChange={(event) => update("schedule_value", `${weeklyDay} ${event.currentTarget.value}`)} />
            </div>
            <FieldError id="schedule_value-error" message={visibleErrors.schedule_value} />
          </div>
        ) : draft.schedule_kind === "cron" ? (
          <div className="field">
            <label htmlFor="report-cron">Cron-выражение</label>
            <input id="report-cron" {...fieldProps("schedule_value")} placeholder="0 9 * * *" value={draft.schedule_value} onChange={(event) => update("schedule_value", event.currentTarget.value)} />
            <small>Пять полей, не чаще одного раза в час</small>
            <FieldError id="schedule_value-error" message={visibleErrors.schedule_value} />
          </div>
        ) : (
          <div className="field">
            <label htmlFor="report-time">Время</label>
            <input id="report-time" {...fieldProps("schedule_value")} type="time" value={draft.schedule_value} onChange={(event) => update("schedule_value", event.currentTarget.value)} />
            <FieldError id="schedule_value-error" message={visibleErrors.schedule_value} />
          </div>
        )}
        <div className="field">
          <label htmlFor="report-timezone">Часовой пояс</label>
          <input id="report-timezone" {...fieldProps("timezone")} maxLength={64} value={draft.timezone} onChange={(event) => update("timezone", event.currentTarget.value)} />
          <FieldError id="timezone-error" message={visibleErrors.timezone} />
        </div>
        {serverReport ? (
          <p className="next-run"><span>Следующий запуск</span><strong>{localizedDate(serverReport.next_run_at)}</strong></p>
        ) : null}
      </CollapsibleSection>

      {notice ? (
        <div className={`notice notice--${notice.kind}`} role={notice.kind === "error" ? "alert" : "status"}>
          <span>{notice.text}</span>
          {notice.action === "save" ? <button type="button" onClick={() => void save()} disabled={saving}>Повторить</button> : null}
          {notice.action === "reconcile-create" ? <button type="button" onClick={() => void retryCreateReconciliation()}>Проверить ещё раз</button> : null}
          {notice.action === "reconfirm-delete" ? <button type="button" onClick={() => { setNotice(null); setConfirmDelete(true); }}>Повторить удаление</button> : null}
        </div>
      ) : null}

      <div className="editor-actions">
        <button className="button button--primary" type="submit" disabled={!valid || !dirty || saving || deleting || confirmDelete || createUncertain || sourceBusy}>
          {saving ? "Сохраняем…" : "Сохранить"}
        </button>
        {serverReport ? (
          <button className="button button--text-danger" disabled={saving || deleting || sourceBusy} type="button" onClick={() => setConfirmDelete(true)}>
            Удалить отчёт
          </button>
        ) : null}
      </div>

      {confirmDelete ? (
        <ConfirmSheet
          title="Удалить отчёт?"
          description="Отчёт и его источники будут удалены без возможности восстановления."
          confirmLabel="Да, удалить"
          busy={deleting}
          onCancel={() => setConfirmDelete(false)}
          onConfirm={() => void remove()}
        />
      ) : null}
      </form>
      {serverReport && sourceForms.length > 0 ? (
        <SourceList
          key={serverReport.id}
          reportId={serverReport.id}
          definitions={sourceForms}
          onBusyChange={handleSourceBusyChange}
          onCountChange={onSourceCountChange}
          suspended={confirmDelete || deleting || saving}
        />
      ) : null}
    </>
  );
}
