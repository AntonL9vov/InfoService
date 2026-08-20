import type { ReportSummary } from "../../App";

type DashboardProps = {
  reports: ReportSummary[];
  deepseekPresent: boolean;
  togglingIds: ReadonlySet<string>;
  onCreate: () => void;
  onCredentials: () => void;
  onOpenReport: (report: ReportSummary) => void;
  onToggleReport: (report: ReportSummary, enabled: boolean) => void;
};

function sourceLabel(count: number): string {
  const mod100 = count % 100;
  const mod10 = count % 10;
  if (mod100 >= 11 && mod100 <= 14) return `${count} источников`;
  if (mod10 === 1) return `${count} источник`;
  if (mod10 >= 2 && mod10 <= 4) return `${count} источника`;
  return `${count} источников`;
}

function itemsLabel(count: number): string {
  const mod100 = count % 100;
  const mod10 = count % 10;
  if (mod100 >= 11 && mod100 <= 14) return `${count} материалов`;
  if (mod10 === 1) return `${count} материал`;
  if (mod10 >= 2 && mod10 <= 4) return `${count} материала`;
  return `${count} материалов`;
}

function shortDate(value: string | null): string | null {
  if (!value) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return new Intl.DateTimeFormat("ru-RU", {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  }).format(date);
}

function lastRunLine(report: ReportSummary): { text: string; failed: boolean } | null {
  const lastRun = report.last_run;
  if (!lastRun) return null;
  const when = shortDate(lastRun.finished_at);
  if (lastRun.status === "failed") {
    return { text: `⚠️ Последний запуск не удался${when ? ` · ${when}` : ""}`, failed: true };
  }
  return {
    text: `Последний запуск: ${itemsLabel(lastRun.items_selected)}${when ? ` · ${when}` : ""}`,
    failed: false,
  };
}

function nextRunLabel(value: string | null, enabled: boolean): string {
  if (!enabled) return "Расписание приостановлено";
  const when = shortDate(value);
  return when ? `Следующий запуск: ${when}` : "Следующий запуск не назначен";
}

function Onboarding({ deepseekPresent, onCreate, onCredentials }: Pick<DashboardProps, "deepseekPresent" | "onCreate" | "onCredentials">) {
  return (
    <section className="empty-state">
      <div className="empty-state__icon" aria-hidden="true">◎</div>
      <h2>Соберём первый отчёт</h2>
      <ol className="onboarding-steps">
        <li className={deepseekPresent ? "onboarding-step onboarding-step--done" : "onboarding-step"}>
          <span aria-hidden="true">{deepseekPresent ? "✓" : "1"}</span>
          Добавьте ключ DeepSeek — он оценивает и пересказывает новости
        </li>
        <li className="onboarding-step">
          <span aria-hidden="true">{deepseekPresent ? "1" : "2"}</span>
          Создайте отчёт и назовите его темой: «Баскетбол», «Новости Москвы»
        </li>
        <li className="onboarding-step">
          <span aria-hidden="true">{deepseekPresent ? "2" : "3"}</span>
          Добавьте источники — Telegram-каналы, RSS, GitHub
        </li>
      </ol>
      <button className="button button--primary" type="button" onClick={onCreate}>Создать отчёт</button>
      <button className="button button--secondary" type="button" onClick={onCredentials}>
        {deepseekPresent ? "API-ключи" : "Добавить ключ"}
      </button>
    </section>
  );
}

export function Dashboard({ reports, deepseekPresent, togglingIds, onCreate, onCredentials, onOpenReport, onToggleReport }: DashboardProps) {
  if (reports.length === 0) {
    return (
      <div className="dashboard">
        <Onboarding deepseekPresent={deepseekPresent} onCreate={onCreate} onCredentials={onCredentials} />
      </div>
    );
  }

  return (
    <div className="dashboard">
      <div className="dashboard-actions">
        <button className="button button--primary" type="button" onClick={onCreate}>
          <span aria-hidden="true">＋</span>
          Создать отчёт
        </button>
        <button className="button button--secondary" type="button" onClick={onCredentials}>
          <span aria-hidden="true">◆</span>
          API-ключи
        </button>
      </div>

      {(
        <section className="report-list" aria-label="Список отчётов">
          {reports.map((report) => {
            const lastRun = lastRunLine(report);
            return (
              <article className="report-card" key={report.id}>
                <button className="report-card__body" type="button" onClick={() => onOpenReport(report)}>
                  <span className="report-card__topline">
                    <strong>{report.name}</strong>
                  </span>
                  <span className="report-card__meta">
                    <span>{sourceLabel(report.source_count)}</span>
                    <span aria-hidden="true">·</span>
                    <span>{nextRunLabel(report.next_run_at, report.enabled)}</span>
                  </span>
                  {lastRun ? (
                    <span className={`report-card__meta${lastRun.failed ? " report-card__meta--failed" : ""}`}>
                      {lastRun.text}
                    </span>
                  ) : null}
                </button>
                <label className="switch">
                  <input
                    aria-label={`Отчёт «${report.name}» включён`}
                    checked={report.enabled}
                    disabled={togglingIds.has(report.id)}
                    type="checkbox"
                    onChange={(event) => onToggleReport(report, event.currentTarget.checked)}
                  />
                  <span aria-hidden="true" className="switch__track" />
                </label>
              </article>
            );
          })}
        </section>
      )}
    </div>
  );
}
