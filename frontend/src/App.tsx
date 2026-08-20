import { useCallback, useEffect, useRef, useState } from "react";

import { ApiError, api, onUnauthorized } from "./api";
import { AppShell } from "./components/AppShell";
import { ConfirmSheet } from "./components/ConfirmSheet";
import { Dashboard } from "./features/dashboard/Dashboard";
import {
  CredentialEditor,
  type CredentialChange,
  type DeepSeekCredentialStatus,
} from "./features/credentials/CredentialEditor";
import { projectCredentialStatus } from "./features/credentials/credentialStatus";
import {
  ReportEditor,
  type ReportResponse,
  type ScheduleKind,
} from "./features/reports/ReportEditor";
import { telegram } from "./telegram";
import type { SourceFormDefinition } from "./types";

export type ReportLastRun = {
  status: string;
  items_selected: number;
  finished_at: string | null;
};

export type ReportSummary = {
  id: string;
  name: string;
  enabled: boolean;
  next_run_at: string | null;
  source_count: number;
  last_run?: ReportLastRun | null;
};

type BootstrapResponse = {
  user: {
    telegram_user_id: number;
    language: string;
    timezone: string;
  };
  reports: ReportSummary[];
  source_forms: SourceFormDefinition[];
  schedule_kinds: ScheduleKind[];
  deepseek: DeepSeekCredentialStatus;
};

type BootstrapWireResponse = Omit<BootstrapResponse, "deepseek"> & { deepseek: unknown };

type Navigation =
  | { screen: "dashboard" }
  | { screen: "report-create" }
  | { screen: "report-edit"; reportId: string }
  | { screen: "credentials" };

type BackButtonLike = {
  show?: () => void;
  hide?: () => void;
  onClick?: (callback: () => void) => void;
  offClick?: (callback: () => void) => void;
};

function messageFor(error: unknown): string {
  return error instanceof ApiError ? error.message : "Не удалось загрузить настройки.";
}

export function App() {
  const [bootstrap, setBootstrap] = useState<BootstrapResponse | null>(null);
  const [bootstrapError, setBootstrapError] = useState<string | null>(null);
  const [bootstrapLoading, setBootstrapLoading] = useState(true);
  const [navigation, setNavigation] = useState<Navigation>({ screen: "dashboard" });
  const [activeReport, setActiveReport] = useState<ReportResponse | null>(null);
  const [reportLoading, setReportLoading] = useState(false);
  const [reportError, setReportError] = useState<string | null>(null);
  const [authExpired, setAuthExpired] = useState(false);
  const [confirmCredentialExit, setConfirmCredentialExit] = useState(false);
  const [editorBusy, setEditorBusy] = useState(false);
  const [togglingIds, setTogglingIds] = useState<ReadonlySet<string>>(new Set());
  const started = useRef(false);
  const deepLinkConsumed = useRef(false);
  const reportRequestId = useRef(0);
  const navigationEpoch = useRef(0);
  const credentialDirtyRef = useRef(false);
  const editorBusyRef = useRef(false);
  const handleCredentialDirtyChange = useCallback((dirty: boolean) => {
    credentialDirtyRef.current = dirty;
  }, []);
  const handleEditorBusyChange = useCallback((busy: boolean) => {
    editorBusyRef.current = busy;
    setEditorBusy(busy);
  }, []);

  useEffect(() => onUnauthorized(() => setAuthExpired(true)), []);

  const loadBootstrap = useCallback(async () => {
    setBootstrapLoading(true);
    setBootstrapError(null);
    try {
      const response = await api.request<BootstrapWireResponse>("/api/v1/bootstrap");
      setBootstrap({
        user: response.user,
        reports: response.reports,
        source_forms: response.source_forms,
        schedule_kinds: response.schedule_kinds,
        deepseek: projectCredentialStatus(response.deepseek),
      });
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) setAuthExpired(true);
      setBootstrapError(messageFor(error));
    } finally {
      setBootstrapLoading(false);
    }
  }, []);

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    void loadBootstrap();
  }, [loadBootstrap]);

  const finishDashboard = useCallback(() => {
    navigationEpoch.current += 1;
    reportRequestId.current += 1;
    setNavigation({ screen: "dashboard" });
    setActiveReport(null);
    setReportError(null);
    credentialDirtyRef.current = false;
    editorBusyRef.current = false;
    setEditorBusy(false);
    setConfirmCredentialExit(false);
  }, []);

  const goDashboard = useCallback(() => {
    if (editorBusyRef.current) return;
    if (navigation.screen === "credentials" && credentialDirtyRef.current) {
      setConfirmCredentialExit(true);
      return;
    }
    finishDashboard();
  }, [finishDashboard, navigation.screen]);

  useEffect(() => {
    const button = telegram.backButton as BackButtonLike | undefined;
    if (!button) return;
    if (authExpired || navigation.screen === "dashboard" || editorBusy) {
      button.hide?.();
      return;
    }
    button.show?.();
    button.onClick?.(goDashboard);
    return () => {
      button.offClick?.(goDashboard);
    };
  }, [authExpired, editorBusy, goDashboard, navigation.screen]);

  useEffect(() => {
    if (authExpired || navigation.screen === "dashboard") telegram.hideMainButton();
  }, [authExpired, navigation.screen]);

  const openReport = useCallback(async (summary: ReportSummary) => {
    navigationEpoch.current += 1;
    const requestId = ++reportRequestId.current;
    setNavigation({ screen: "report-edit", reportId: summary.id });
    setActiveReport(null);
    setReportError(null);
    setReportLoading(true);
    try {
      const response = await api.request<ReportResponse>(`/api/v1/reports/${summary.id}`);
      if (reportRequestId.current === requestId) setActiveReport(response);
    } catch (error) {
      if (reportRequestId.current === requestId) setReportError(messageFor(error));
    } finally {
      if (reportRequestId.current === requestId) setReportLoading(false);
    }
  }, []);

  const retryReport = useCallback(() => {
    if (navigation.screen !== "report-edit" || !bootstrap) return;
    const summary = bootstrap.reports.find((item) => item.id === navigation.reportId);
    if (summary) void openReport(summary);
  }, [bootstrap, navigation, openReport]);

  const handleSaved = useCallback((saved: ReportResponse, editorEpoch: number) => {
    setBootstrap((current) => {
      if (!current) return current;
      const existing = current.reports.find((item) => item.id === saved.id);
      const summary: ReportSummary = {
        id: saved.id,
        name: saved.name,
        enabled: saved.enabled,
        next_run_at: saved.next_run_at,
        source_count: existing?.source_count ?? 0,
        last_run: existing?.last_run ?? null,
      };
      return {
        ...current,
        reports: existing
          ? current.reports.map((item) => item.id === saved.id ? summary : item)
          : [...current.reports, summary],
      };
    });
    if (navigationEpoch.current !== editorEpoch) return;
    navigationEpoch.current += 1;
    setActiveReport(saved);
    setNavigation({ screen: "report-edit", reportId: saved.id });
  }, []);

  const handleDeleted = useCallback((reportId: string, editorEpoch: number) => {
    setBootstrap((current) => current ? {
      ...current,
      reports: current.reports.filter((item) => item.id !== reportId),
    } : current);
    if (navigationEpoch.current === editorEpoch) finishDashboard();
  }, [finishDashboard]);

  const handleToggleReport = useCallback(async (summary: ReportSummary, enabled: boolean) => {
    setTogglingIds((current) => new Set(current).add(summary.id));
    try {
      const saved = await api.request<{ id: string; enabled: boolean; next_run_at: string | null }>(
        `/api/v1/reports/${summary.id}`,
        { method: "PATCH", body: JSON.stringify({ enabled }) },
      );
      telegram.haptic("success");
      setBootstrap((current) => current ? {
        ...current,
        reports: current.reports.map((item) => item.id === summary.id ? {
          ...item,
          enabled: saved.enabled,
          next_run_at: saved.next_run_at,
        } : item),
      } : current);
    } catch (error) {
      telegram.haptic("error");
      if (error instanceof ApiError && error.status === 401) setAuthExpired(true);
    } finally {
      setTogglingIds((current) => {
        const next = new Set(current);
        next.delete(summary.id);
        return next;
      });
    }
  }, []);

  // A report card button in the bot opens the app with ?report=<id>.
  useEffect(() => {
    if (!bootstrap || deepLinkConsumed.current) return;
    deepLinkConsumed.current = true;
    const requested = new URLSearchParams(window.location.search).get("report");
    if (!requested) return;
    const summary = bootstrap.reports.find((item) => item.id === requested);
    if (summary) void openReport(summary);
  }, [bootstrap, openReport]);

  const handleSourceCount = useCallback((reportId: string, sourceCount: number) => {
    setBootstrap((current) => {
      if (!current) return current;
      const report = current.reports.find((item) => item.id === reportId);
      if (!report || report.source_count === sourceCount) return current;
      return {
        ...current,
        reports: current.reports.map((item) => item.id === reportId ? {
          ...item,
          source_count: sourceCount,
        } : item),
      };
    });
  }, []);

  const handleCredentialChanged = useCallback((
    status: DeepSeekCredentialStatus,
    change: CredentialChange,
  ) => {
    setBootstrap((current) => current ? {
      ...current,
      deepseek: status,
      reports: current.reports.map((report) => ({
        ...report,
        enabled: change === "saved",
      })),
    } : current);
  }, []);

  if (authExpired) {
    return (
      <AppShell title="Сессия истекла">
        <div className="screen-state screen-state--error" role="alert">
          <strong>Откройте Mini App заново</strong>
          <p>Срок действия данных Telegram истёк. Закройте это окно и снова откройте настройки из бота.</p>
          <button className="button button--primary" type="button" onClick={() => telegram.close()}>Закрыть</button>
        </div>
      </AppShell>
    );
  }

  if (bootstrapLoading && !bootstrap) {
    return (
      <AppShell title="Мои отчёты">
        <div className="screen-state" role="status"><span className="loader" />Загружаем настройки…</div>
      </AppShell>
    );
  }

  if (bootstrapError && !bootstrap) {
    return (
      <AppShell title="Мои отчёты">
        <div className="screen-state screen-state--error" role="alert">
          <strong>Не удалось загрузить настройки</strong>
          <p>{bootstrapError}</p>
          <button className="button button--primary" type="button" onClick={() => void loadBootstrap()}>Повторить</button>
        </div>
      </AppShell>
    );
  }

  if (!bootstrap) return null;

  if (navigation.screen === "report-create") {
    const editorEpoch = navigationEpoch.current;
    return (
      <AppShell title="Новый отчёт" onBack={goDashboard} backDisabled={editorBusy}>
        <ReportEditor
          report={null}
          defaults={{
            language: bootstrap.user.language === "en" ? "en" : "ru",
            timezone: bootstrap.user.timezone,
          }}
          knownReportIds={bootstrap.reports.map((item) => item.id)}
          scheduleKinds={bootstrap.schedule_kinds}
          sourceForms={bootstrap.source_forms}
          onBusyChange={handleEditorBusyChange}
          onSaved={(saved) => handleSaved(saved, editorEpoch)}
          onDeleted={(reportId) => handleDeleted(reportId, editorEpoch)}
        />
      </AppShell>
    );
  }

  if (navigation.screen === "report-edit") {
    const editorEpoch = navigationEpoch.current;
    return (
      <AppShell title="Настройка отчёта" onBack={goDashboard} backDisabled={editorBusy}>
        {reportLoading ? <div className="screen-state" role="status"><span className="loader" />Загружаем отчёт…</div> : null}
        {reportError ? (
          <div className="screen-state screen-state--error" role="alert">
            <strong>Не удалось открыть отчёт</strong>
            <p>{reportError}</p>
            <button className="button button--primary" type="button" onClick={retryReport}>Повторить</button>
          </div>
        ) : null}
        {activeReport ? (
          <ReportEditor
            report={activeReport}
            defaults={{
              language: bootstrap.user.language === "en" ? "en" : "ru",
              timezone: bootstrap.user.timezone,
            }}
            scheduleKinds={bootstrap.schedule_kinds}
            sourceForms={bootstrap.source_forms}
            onBusyChange={handleEditorBusyChange}
            onSourceCountChange={(count) => handleSourceCount(activeReport.id, count)}
            onSaved={(saved) => handleSaved(saved, editorEpoch)}
            onDeleted={(reportId) => handleDeleted(reportId, editorEpoch)}
          />
        ) : null}
      </AppShell>
    );
  }

  if (navigation.screen === "credentials") {
    return (
      <AppShell title="API-ключи" onBack={goDashboard} backDisabled={editorBusy}>
        <CredentialEditor
          status={bootstrap.deepseek}
          onChanged={(status, change) => handleCredentialChanged(status, change)}
          onBusyChange={handleEditorBusyChange}
          onDirtyChange={handleCredentialDirtyChange}
          onUnauthorized={() => setAuthExpired(true)}
          suspended={confirmCredentialExit}
        />
        {confirmCredentialExit ? (
          <ConfirmSheet
            title="Выйти без сохранения?"
            description="Введённый ключ будет удалён из поля и не будет сохранён."
            confirmLabel="Да, выйти"
            onCancel={() => setConfirmCredentialExit(false)}
            onConfirm={finishDashboard}
          />
        ) : null}
      </AppShell>
    );
  }

  return (
    <AppShell title="Мои отчёты">
      <Dashboard
        reports={bootstrap.reports}
        deepseekPresent={bootstrap.deepseek.present}
        togglingIds={togglingIds}
        onToggleReport={(summary, enabled) => void handleToggleReport(summary, enabled)}
        onCreate={() => {
          navigationEpoch.current += 1;
          setNavigation({ screen: "report-create" });
        }}
        onCredentials={() => {
          navigationEpoch.current += 1;
          setNavigation({ screen: "credentials" });
        }}
        onOpenReport={(summary) => void openReport(summary)}
      />
    </AppShell>
  );
}
