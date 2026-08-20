import type { ReactNode } from "react";

type CollapsibleSectionProps = {
  id: string;
  icon: string;
  title: string;
  summary: string;
  open: boolean;
  error?: boolean;
  onToggle: () => void;
  children: ReactNode;
};

/**
 * Settings-style section card: a tappable header with a live value preview
 * and a collapsible body. Collapse is CSS-only so form state (and tests)
 * keep every field in the DOM.
 */
export function CollapsibleSection({ id, icon, title, summary, open, error, onToggle, children }: CollapsibleSectionProps) {
  return (
    <section className={`form-section${open ? " form-section--open" : ""}`} aria-labelledby={`${id}-heading`}>
      <button
        aria-controls={`${id}-body`}
        aria-expanded={open}
        className="section-toggle"
        id={`${id}-heading`}
        type="button"
        onClick={onToggle}
      >
        <span aria-hidden="true" className="section-toggle__icon">{icon}</span>
        <span className="section-toggle__text">
          <span className="section-toggle__title">{title}</span>
          <span className={`section-toggle__summary${error ? " section-toggle__summary--error" : ""}`}>
            {error ? "Проверьте значения" : summary}
          </span>
        </span>
        <span aria-hidden="true" className="section-toggle__chevron">{open ? "▴" : "▾"}</span>
      </button>
      <div className={`section-body${open ? "" : " section-body--collapsed"}`} id={`${id}-body`}>
        {children}
      </div>
    </section>
  );
}
