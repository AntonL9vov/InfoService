import { FieldError } from "./FieldError";
import type { SourceFieldDefinition } from "../types";

export type DynamicFieldValue = string | boolean;

type DynamicFieldProps = {
  field: SourceFieldDefinition;
  id: string;
  value: DynamicFieldValue;
  error?: string;
  disabled?: boolean;
  onChange: (value: DynamicFieldValue) => void;
};

function describedBy(error: string | undefined, id: string): string | undefined {
  return error ? `${id}-error` : undefined;
}

export function DynamicField({ field, id, value, error, disabled = false, onChange }: DynamicFieldProps) {
  const shared = {
    "aria-describedby": describedBy(error, id),
    "aria-invalid": error ? true : undefined,
    disabled,
    id,
    name: field.name,
    required: field.required,
  };

  if (field.input_type === "toggle") {
    return (
      <div className="dynamic-field dynamic-field--toggle">
        <div className="toggle-field">
          <label htmlFor={id}><strong>{field.label}</strong></label>
          <input
            {...shared}
            checked={value === true}
            type="checkbox"
            onChange={(event) => onChange(event.currentTarget.checked)}
          />
        </div>
        <FieldError id={`${id}-error`} message={error} />
      </div>
    );
  }

  const minLength = field.constraints.min_length;
  const maxLength = field.constraints.max_length;
  const textValue = typeof value === "string" ? value : "";

  return (
    <div className="field dynamic-field">
      <label htmlFor={id}>{field.label}</label>
      {field.input_type === "select" ? (
        <select {...shared} value={textValue} onChange={(event) => onChange(event.currentTarget.value)}>
          {field.options.map((option) => (
            <option key={option.value} value={option.value}>{option.label}</option>
          ))}
        </select>
      ) : field.input_type === "string_list" ? (
        <>
          <textarea
            {...shared}
            maxLength={maxLength}
            rows={3}
            value={textValue}
            onChange={(event) => onChange(event.currentTarget.value)}
          />
          <small>Через запятую или с новой строки</small>
        </>
      ) : (
        <input
          {...shared}
          max={field.input_type === "number" ? field.constraints.max : undefined}
          maxLength={maxLength}
          min={field.input_type === "number" ? field.constraints.min : undefined}
          minLength={minLength}
          step={field.input_type === "number" ? 1 : undefined}
          type={field.input_type}
          value={textValue}
          onChange={(event) => onChange(event.currentTarget.value)}
        />
      )}
      <FieldError id={`${id}-error`} message={error} />
    </div>
  );
}
