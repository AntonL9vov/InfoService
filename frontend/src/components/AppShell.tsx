import type { ReactNode } from "react";

type AppShellProps = {
  title: string;
  children: ReactNode;
  onBack?: () => void;
  actions?: ReactNode;
};

export function AppShell({ title, children, onBack, actions }: AppShellProps) {
  return (
    <div className="app-shell">
      <header className="app-header">
        <div className="app-header__title-row">
          {onBack ? (
            <button className="icon-button" type="button" onClick={onBack} aria-label="Назад">
              <span aria-hidden="true">←</span>
            </button>
          ) : null}
          <h1>{title}</h1>
        </div>
        {actions ? <div className="app-header__actions">{actions}</div> : null}
      </header>
      <main className="app-content">{children}</main>
    </div>
  );
}
