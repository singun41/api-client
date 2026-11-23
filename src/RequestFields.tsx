import { HeaderNameInput } from "./HeaderNameInput";
import type { RequestField } from "./http";

export interface EditableField extends RequestField {
  id: number;
}

interface RequestFieldsProps {
  label: string;
  prefix: string;
  rows: EditableField[];
  fixedRowId?: number;
  onChange: (rows: EditableField[]) => void;
  errorField?: string;
}

let nextRowId = 0;

export function toEditableField(row: RequestField): EditableField {
  return { ...row, id: nextRowId++ };
}

export function RequestFields({ label, prefix, rows, fixedRowId, onChange, errorField }: RequestFieldsProps) {
  function update(id: number, change: Partial<RequestField>) {
    onChange(rows.map((row) => {
      if (row.id !== id) return row;
      const updated = { ...row, ...change };
      if (updated.name !== row.name || updated.value !== row.value) delete updated.encoded;
      return updated;
    }));
  }

  return (
    <div className="request-fields" role="group" aria-label={label}>
      <div className="field-toolbar">
        <span>{label}</span>
        <button
          className="button secondary-button"
          type="button"
          aria-label={label + " 추가"}
          onClick={() => onChange([...rows, toEditableField({ enabled: true, name: "", value: "" })])}
        >
          + 추가
        </button>
      </div>
      {rows.length === 0 && <p className="muted">추가된 항목이 없습니다.</p>}
      {rows.map((row, index) => {
        const fixed = row.id === fixedRowId;
        const field = prefix + "." + index;
        const rowLabel = fixed ? row.name : label + " " + (index + 1) + "행";
        const nameProps = {
          "aria-label": rowLabel + " 이름",
          placeholder: "이름",
          autoCapitalize: "none",
          spellCheck: false,
          value: row.name,
          "aria-invalid": errorField === field + ".name",
          "aria-describedby": errorField === field + ".name" ? "request-error" : undefined,
        };
        return (
          <div className="field-row" key={row.id} data-inactive={!row.enabled}>
            <input
              type="checkbox"
              aria-label={rowLabel + " 사용"}
              checked={row.enabled}
              onChange={(event) => update(row.id, { enabled: event.target.checked })}
            />
            {fixed ? (
              <code>{row.name}</code>
            ) : prefix === "headers" ? (
              <HeaderNameInput {...nameProps} onChange={(name) => update(row.id, { name })} />
            ) : (
              <input {...nameProps} onChange={(event) => update(row.id, { name: event.target.value })} />
            )}
            <input
              aria-label={rowLabel + " 값"}
              placeholder="값"
              autoCapitalize="none"
              spellCheck={false}
              value={row.value}
              aria-invalid={errorField === field + ".value"}
              aria-describedby={errorField === field + ".value" ? "request-error" : undefined}
              onChange={(event) => update(row.id, { value: event.target.value })}
            />
            {!fixed && (
              <button
                className="remove-button"
                type="button"
                aria-label={rowLabel + " 삭제"}
                onClick={() => onChange(rows.filter((other) => other.id !== row.id))}
              >
                ×
              </button>
            )}
          </div>
        );
      })}
    </div>
  );
}
