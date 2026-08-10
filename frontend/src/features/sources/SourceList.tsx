import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { ApiError, api } from "../../api";
import { ConfirmSheet } from "../../components/ConfirmSheet";
import type { SourceFormDefinition, SourceResponse, SourceWriteRequest } from "../../types";
import { SourceEditor } from "./SourceEditor";

type SourceListProps = {
  reportId: string;
  definitions?: readonly SourceFormDefinition[];
  initialSources?: SourceResponse[];
  suspended?: boolean;
  onBusyChange?: (busy: boolean) => void;
  onCountChange?: (count: number) => void;
};

type EditorState = { kind: "create" } | { kind: "edit"; sourceId: string };
type Notice = { text: string; action?: "delete"; source?: SourceResponse };

const EMPTY_DEFINITIONS: readonly SourceFormDefinition[] = [];

function messageFor(error: unknown): string {
  return error instanceof ApiError ? error.message : "Не удалось выполнить запрос.";
}

function payloadForToggle(source: SourceResponse): SourceWriteRequest {
  const enabled = !source.enabled;
  return {
    source_type: source.source_type,
    enabled,
    config: { ...source.config, enabled },
  };
}

export function SourceList({
  reportId,
  definitions = EMPTY_DEFINITIONS,
  initialSources,
  suspended = false,
  onBusyChange,
  onCountChange,
}: SourceListProps) {
  const [sources, setSources] = useState<SourceResponse[]>(initialSources ?? []);
  const [loading, setLoading] = useState(initialSources === undefined);
  const [listReady, setListReady] = useState(initialSources !== undefined);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [editor, setEditor] = useState<EditorState | null>(null);
  const [createType, setCreateType] = useState(definitions[0]?.type ?? "");
  const [editorDirty, setEditorDirty] = useState(false);
  const [editorBusy, setEditorBusy] = useState(false);
  const [confirmCancel, setConfirmCancel] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState<SourceResponse | null>(null);
  const [busyIds, setBusyIds] = useState<Set<string>>(() => new Set());
  const [deleting, setDeleting] = useState(false);
  const requestId = useRef(0);
  const editorEpoch = useRef(0);
  const listMutationLock = useRef(false);
  const mounted = useRef(true);
  const incomingReportId = useRef(reportId);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      onBusyChange?.(false);
    };
  }, [onBusyChange]);

  useEffect(() => {
    if (listReady) onCountChange?.(sources.length);
  }, [listReady, onCountChange, sources.length]);

  const load = useCallback(async () => {
    const currentRequest = ++requestId.current;
    setLoading(true);
    setListReady(false);
    setLoadError(null);
    try {
      const listed = await api.request<SourceResponse[]>(`/api/v1/reports/${reportId}/sources`);
      if (mounted.current && requestId.current === currentRequest) {
        setSources(listed);
        setListReady(true);
      }
    } catch (error) {
      if (mounted.current && requestId.current === currentRequest) {
        setListReady(false);
        setLoadError(messageFor(error));
      }
    } finally {
      if (mounted.current && requestId.current === currentRequest) setLoading(false);
    }
  }, [reportId]);

  useEffect(() => {
    if (incomingReportId.current !== reportId) {
      incomingReportId.current = reportId;
      requestId.current += 1;
      editorEpoch.current += 1;
      listMutationLock.current = false;
      setSources(initialSources ?? []);
      setListReady(initialSources !== undefined);
      setEditor(null);
      setNotice(null);
      setLoadError(null);
      setCreateType(definitions[0]?.type ?? "");
      if (initialSources === undefined) void load();
      else setLoading(false);
      return;
    }
    if (initialSources === undefined) void load();
  }, [initialSources, load, reportId]);

  useEffect(() => {
    if (!definitions.some((item) => item.type === createType)) {
      setCreateType(definitions[0]?.type ?? "");
    }
  }, [createType, definitions]);

  const definitionByType = useMemo(
    () => new Map(definitions.map((definition) => [definition.type, definition])),
    [definitions],
  );

  const markBusy = (sourceId: string, busy: boolean) => {
    setBusyIds((current) => {
      const next = new Set(current);
      if (busy) next.add(sourceId);
      else next.delete(sourceId);
      return next;
    });
  };

  const beginMutation = useCallback(() => {
    if (listMutationLock.current) return false;
    listMutationLock.current = true;
    onBusyChange?.(true);
    return true;
  }, [onBusyChange]);

  const endMutation = useCallback(() => {
    listMutationLock.current = false;
    onBusyChange?.(false);
  }, [onBusyChange]);

  const handleEditorBusyChange = useCallback((busy: boolean) => {
    setEditorBusy(busy);
    onBusyChange?.(busy);
  }, [onBusyChange]);

  const reconcileList = useCallback(async (): Promise<SourceResponse[] | null> => {
    try {
      const listed = await api.request<SourceResponse[]>(`/api/v1/reports/${reportId}/sources`);
      if (mounted.current) setSources(listed);
      return listed;
    } catch {
      return null;
    }
  }, [reportId]);

  const toggle = useCallback(async (source: SourceResponse) => {
    if (suspended) return;
    if (!beginMutation()) return;
    markBusy(source.id, true);
    setNotice(null);
    const payload = payloadForToggle(source);
    try {
      const saved = await api.request<SourceResponse>(`/api/v1/sources/${source.id}`, {
        method: "PATCH",
        body: JSON.stringify(payload),
      });
      if (mounted.current) {
        setSources((current) => current.map((item) => item.id === saved.id ? saved : item));
      }
    } catch (error) {
      let reconciled = false;
      if (error instanceof ApiError && error.status === 0) {
        const listed = await reconcileList();
        const authoritative = listed?.find((item) => item.id === source.id);
        reconciled = authoritative?.enabled === payload.enabled;
      }
      if (mounted.current && !reconciled) setNotice({ text: messageFor(error) });
    } finally {
      endMutation();
      if (mounted.current) markBusy(source.id, false);
    }
  }, [beginMutation, endMutation, reconcileList, suspended]);

  const remove = useCallback(async () => {
    const source = confirmDelete;
    if (!source || suspended) return;
    if (deleting || !beginMutation()) return;
    setDeleting(true);
    setNotice(null);
    try {
      await api.request<void>(`/api/v1/sources/${source.id}`, { method: "DELETE" });
      if (mounted.current) {
        setSources((current) => current.filter((item) => item.id !== source.id));
        setConfirmDelete(null);
      }
    } catch (error) {
      let removed = false;
      if (error instanceof ApiError && error.status === 0) {
        const listed = await reconcileList();
        removed = listed !== null && !listed.some((item) => item.id === source.id);
      }
      if (mounted.current) {
        setConfirmDelete(null);
        if (!removed) setNotice({ text: messageFor(error), action: "delete", source });
      }
    } finally {
      endMutation();
      if (mounted.current) setDeleting(false);
    }
  }, [beginMutation, confirmDelete, deleting, endMutation, reconcileList, suspended]);

  const openCreate = () => {
    if (!listReady || loading || loadError || deleting || listMutationLock.current || suspended) return;
    editorEpoch.current += 1;
    setCreateType(definitions[0]?.type ?? "");
    setEditor({ kind: "create" });
    setEditorDirty(false);
    setEditorBusy(false);
    setNotice(null);
  };

  const openEdit = (sourceId: string) => {
    if (suspended || listMutationLock.current) return;
    editorEpoch.current += 1;
    setEditor({ kind: "edit", sourceId });
    setEditorDirty(false);
    setEditorBusy(false);
    setNotice(null);
  };

  const closeEditor = () => {
    if (suspended) return;
    if (editorDirty) {
      setConfirmCancel(true);
      return;
    }
    editorEpoch.current += 1;
    setEditor(null);
  };

  const activeSource = editor?.kind === "edit" ? sources.find((item) => item.id === editor.sourceId) : undefined;
  const activeDefinition = editor?.kind === "edit"
    ? (activeSource ? definitionByType.get(activeSource.source_type) : undefined)
    : definitionByType.get(createType);
  const currentEditorEpoch = editorEpoch.current;
  const listMutationBusy = busyIds.size > 0 || deleting || editorBusy;

  return (
    <section className="form-section source-section" aria-labelledby="sources-section">
      <div className="section-heading source-section__heading">
        <div className="section-heading">
          <span className="section-kicker">04</span>
          <h2 id="sources-section">Источники</h2>
        </div>
        {definitions.length > 0 && !editor ? (
          <button
            className="button button--primary"
            disabled={!listReady || loading || Boolean(loadError) || listMutationBusy || suspended}
            type="button"
            onClick={openCreate}
          >
            Добавить источник
          </button>
        ) : null}
      </div>

      {loading ? <div className="source-state" role="status"><span className="loader" />Загружаем источники…</div> : null}
      {loadError ? (
        <div className="notice notice--error" role="alert">
          <span>{loadError}</span>
          <button type="button" onClick={() => void load()}>Повторить</button>
        </div>
      ) : null}

      {!loading && !loadError && sources.length === 0 && !editor ? (
        <div className="source-empty">
          <strong>Источников пока нет</strong>
          <span>Добавьте каналы, ленты или сервисы для этого отчёта.</span>
        </div>
      ) : null}

      {!editor && sources.length > 0 ? (
        <div className="source-list">
          {sources.map((source) => {
            const definition = definitionByType.get(source.source_type);
            const busy = busyIds.has(source.id);
            return (
              <article className="source-card" key={source.id}>
                <div className="source-card__body">
                  <div className="source-card__title">
                    <strong>{source.display_name}</strong>
                    <span className={`status-pill ${source.enabled ? "status-pill--enabled" : "status-pill--paused"}`}>
                      <span aria-hidden="true" />{source.enabled ? "Включён" : "Выключен"}
                    </span>
                  </div>
                  <span className="source-card__type">{definition?.label ?? source.source_type}</span>
                </div>
                <div className="source-card__actions">
                  <button
                    aria-label={`${source.enabled ? "Отключить" : "Включить"} ${source.display_name}`}
                    className="button button--secondary"
                    disabled={busy || listMutationBusy || suspended}
                    type="button"
                    onClick={() => void toggle(source)}
                  >
                    {busy ? "Обновляем…" : source.enabled ? "Отключить" : "Включить"}
                  </button>
                  {definition ? (
                    <button aria-label={`Изменить ${source.display_name}`} className="button button--secondary" disabled={busy || listMutationBusy || suspended} type="button" onClick={() => openEdit(source.id)}>
                      Изменить
                    </button>
                  ) : null}
                  <button aria-label={`Удалить ${source.display_name}`} className="button button--text-danger" disabled={busy || listMutationBusy || suspended} type="button" onClick={() => setConfirmDelete(source)}>
                    Удалить
                  </button>
                </div>
              </article>
            );
          })}
        </div>
      ) : null}

      {editor?.kind === "create" && definitions.length > 0 ? (
        <div className="field source-type-select">
          <label htmlFor="source-create-type">Тип источника</label>
          <select
            id="source-create-type"
            disabled={editorDirty || editorBusy || deleting || suspended}
            value={createType}
            onChange={(event) => {
              if (editorDirty || editorBusy || deleting || suspended) return;
              editorEpoch.current += 1;
              setCreateType(event.currentTarget.value);
              setEditorDirty(false);
            }}
          >
            {definitions.map((definition) => <option key={definition.type} value={definition.type}>{definition.label}</option>)}
          </select>
        </div>
      ) : null}

      {editor && activeDefinition ? (
        <SourceEditor
          key={`${editor.kind}:${activeSource?.id ?? createType}`}
          definition={activeDefinition}
          reportId={reportId}
          source={activeSource}
          knownSourceIds={sources.map((item) => item.id)}
          listMutationLock={listMutationLock}
          onBusyChange={handleEditorBusyChange}
          onDirtyChange={setEditorDirty}
          onCancel={closeEditor}
          suspended={suspended || confirmCancel || deleting || Boolean(confirmDelete)}
          onSaved={(saved) => {
            if (editorEpoch.current !== currentEditorEpoch) return;
            setSources((current) => {
              const exists = current.some((item) => item.id === saved.id);
              return exists ? current.map((item) => item.id === saved.id ? saved : item) : [...current, saved];
            });
            editorEpoch.current += 1;
            setEditor(null);
            setEditorDirty(false);
            setEditorBusy(false);
          }}
        />
      ) : editor?.kind === "edit" ? (
        <div className="notice notice--error" role="alert">
          <span>Этот тип источника сейчас недоступен для редактирования.</span>
          <button type="button" onClick={() => setEditor(null)}>Назад</button>
        </div>
      ) : null}

      {notice ? (
        <div className="notice notice--error" role="alert">
          <span>{notice.text}</span>
          {notice.action === "delete" && notice.source ? <button type="button" onClick={() => { setConfirmDelete(notice.source ?? null); setNotice(null); }}>Повторить удаление</button> : null}
        </div>
      ) : null}

      {confirmDelete ? (
        <ConfirmSheet
          title="Удалить источник?"
          description={`Источник «${confirmDelete.display_name}» будет удалён без возможности восстановления.`}
          confirmLabel="Да, удалить"
          busy={deleting}
          onCancel={() => setConfirmDelete(null)}
          onConfirm={() => void remove()}
        />
      ) : null}

      {confirmCancel ? (
        <ConfirmSheet
          title="Отменить изменения?"
          description="Несохранённые изменения источника будут потеряны."
          confirmLabel="Да, отменить"
          onCancel={() => setConfirmCancel(false)}
          onConfirm={() => {
            setConfirmCancel(false);
            setEditorDirty(false);
            setEditorBusy(false);
            editorEpoch.current += 1;
            setEditor(null);
          }}
        />
      ) : null}
    </section>
  );
}
