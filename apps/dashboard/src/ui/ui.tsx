"use client";

import { ReactNode } from "react";
import { formatNaira } from "@a1/core/client";
import { useAsync } from "../lib/hooks";

export function Button({
  children,
  onClick,
  kind = "primary",
  busy,
  disabled,
  type = "button",
}: {
  children: ReactNode;
  onClick?: () => void;
  kind?: "primary" | "secondary" | "ghost" | "danger";
  busy?: boolean;
  disabled?: boolean;
  type?: "button" | "submit";
}) {
  return (
    <button type={type} className={`btn btn-${kind}`} onClick={onClick} disabled={disabled || busy}>
      {busy ? "Please wait…" : children}
    </button>
  );
}

export function Field({
  label,
  help,
  error,
  ...rest
}: React.InputHTMLAttributes<HTMLInputElement | HTMLTextAreaElement> & { label: string; help?: string; error?: string | null; multiline?: boolean }) {
  const multiline = "multiline" in rest && rest.multiline;
  const { multiline: _m, ...input } = rest as typeof rest & { multiline?: boolean };
  return (
    <label className="field">
      <span className="field-label">{label}</span>
      {multiline ? <textarea {...(input as React.TextareaHTMLAttributes<HTMLTextAreaElement>)} rows={5} /> : <input {...(input as React.InputHTMLAttributes<HTMLInputElement>)} />}
      {error ? <span className="err">{error}</span> : help ? <span className="muted">{help}</span> : null}
    </label>
  );
}

export function Select({
  label,
  help,
  children,
  ...rest
}: React.SelectHTMLAttributes<HTMLSelectElement> & { label: string; help?: string }) {
  return (
    <label className="field">
      <span className="field-label">{label}</span>
      <select {...rest}>{children}</select>
      {help ? <span className="muted">{help}</span> : null}
    </label>
  );
}

export function Card({ children, title }: { children: ReactNode; title?: string }) {
  return (
    <section className="card">
      {title ? <h2>{title}</h2> : null}
      {children}
    </section>
  );
}

export function Banner({ text, kind = "info" }: { text: string; kind?: "info" | "error" }) {
  return <p className={kind === "error" ? "banner banner-error" : "banner"}>{text}</p>;
}

export function Load<T>({ state, children, label = "Loading…" }: { state: ReturnType<typeof useAsync<T>>; children: (data: T) => ReactNode; label?: string }) {
  if (state.data === null && state.loading) return <p className="muted">{label}</p>;
  if (state.data === null && state.error) {
    return (
      <Banner
        kind="error"
        text={state.error.message}
      />
    );
  }
  if (state.data === null) return null;
  return <>{children(state.data)}</>;
}

export function Money({ kobo }: { kobo: number }) {
  return <span>{formatNaira(kobo)}</span>;
}

export function Chip({ label, selected, onClick }: { label: string; selected: boolean; onClick: () => void }) {
  return (
    <button type="button" className={selected ? "chip chip-on" : "chip"} onClick={onClick} aria-pressed={selected}>
      {selected ? "✓ " : ""}
      {label}
    </button>
  );
}

export function Table({ headers, rows }: { headers: string[]; rows: ReactNode[][] }) {
  return (
    <div className="table-wrap">
      <table>
        <thead>
          <tr>
            {headers.map((h) => (
              <th key={h}>{h}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i}>
              {r.map((c, j) => (
                <td key={j}>{c}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
