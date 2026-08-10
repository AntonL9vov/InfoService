import type { ReportSummary } from "../../App";

type DashboardProps = {
  reports: ReportSummary[];
  onCreate: () => void;
  onCredentials: () => void;
  onOpenReport: (report: ReportSummary) => void;
};

function sourceLabel(count: number): string {
  const mod100 = count % 100;
  const mod10 = count % 10;
  if (mod100 >= 11 && mod100 <= 14) return `${count} источников`;
  if (mod10 === 1) return `${count} источник`;
  if (mod10 >= 2 && mod10 <= 4) return `${count} источника`;
  return `${count} источников`;
}

function nextRunLabel(value: string | null, enabled: boolean): string {
  if (!enabled) return "Расписание приостановлено";
  if (!value) return "Следующий запуск не назначен";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "Следующий запуск не назначен";
  return `Следующий запуск: ${new Intl.DateTimeFormat("ru-RU", {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  }).format(date)}`;
}

export function Dashboard({ reports, onCreate, onCredentials, onOpenReport }: DashboardProps) {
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

      {reports.length === 0 ? (
        <section className="empty-state">
          <div className="empty-state__icon" aria-hidden="true">◎</div>
          <h2>У вас пока нет отчётов</h2>
          <p>Создайте первый обзор и настройте его темы и расписание.</p>
        </section>
      ) : (
        <section className="report-list" aria-label="Список отчётов">
          {reports.map((report) => (
            <button className="report-card" key={report.id} type="button" onClick={() => onOpenReport(report)}>
              <span className="report-card__topline">
                <strong>{report.name}</strong>
                <span className={`status-pill ${report.enabled ? "status-pill--enabled" : "status-pill--paused"}`}>
                  <span aria-hidden="true" />
                  {report.enabled ? "Включён" : "Выключен"}
                </span>
              </span>
              <span className="report-card__meta">
                <span>{sourceLabel(report.source_count)}</span>
                <span aria-hidden="true">·</span>
                <span>{nextRunLabel(report.next_run_at, report.enabled)}</span>
              </span>
              <span className="report-card__arrow" aria-hidden="true">→</span>
            </button>
          ))}
        </section>
      )}
    </div>
  );
}
