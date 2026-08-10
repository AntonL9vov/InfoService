type ConfirmSheetProps = {
  title: string;
  description: string;
  confirmLabel: string;
  busy?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
};

export function ConfirmSheet({
  title,
  description,
  confirmLabel,
  busy = false,
  onConfirm,
  onCancel,
}: ConfirmSheetProps) {
  return (
    <div className="sheet-backdrop" role="presentation" onMouseDown={onCancel}>
      <section
        aria-describedby="confirm-sheet-description"
        aria-labelledby="confirm-sheet-title"
        aria-modal="true"
        className="confirm-sheet"
        onMouseDown={(event) => event.stopPropagation()}
        role="dialog"
      >
        <div className="sheet-handle" aria-hidden="true" />
        <h2 id="confirm-sheet-title">{title}</h2>
        <p id="confirm-sheet-description">{description}</p>
        <div className="sheet-actions">
          <button className="button button--danger" disabled={busy} type="button" onClick={onConfirm}>
            {busy ? "Удаляем…" : confirmLabel}
          </button>
          <button className="button button--secondary" disabled={busy} type="button" onClick={onCancel}>
            Отмена
          </button>
        </div>
      </section>
    </div>
  );
}
