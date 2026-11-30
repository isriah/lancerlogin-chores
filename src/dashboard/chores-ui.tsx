// Small pieces the Admin pages share, built on Core's dashboard classes: notices, status pills, a loading line and dialogs.
import { useEffect, useId, useRef, type ReactNode } from "react";
import { useModalFocus } from "@lancerlogin/module-sdk/dashboard";

export type Tone = "success" | "warning" | "error" | "neutral";

export function Pill({ label, tone }: { label: string; tone: Tone }) {
  return tone === "neutral"
    ? <span className="status-pill ui-status ch-pill-neutral">{label}</span>
    : <span className="status-pill ui-status" data-tone={tone}>{label}</span>;
}

export type NoticeValue = { readonly tone?: "success" | "warning" | "error"; readonly content: ReactNode };

/** A status line. `focusKey` moves focus to it when it changes, for a result the person needs to meet at once. */
export function Notice({ notice, focusKey, action }: { notice: NoticeValue; focusKey?: unknown; action?: ReactNode }) {
  const ref = useRef<HTMLParagraphElement>(null);
  useEffect(() => { if (focusKey) ref.current?.focus(); }, [focusKey]);
  return <p ref={ref} tabIndex={-1} className={`ui-status settings-notice ch-notice${action ? " ch-notice-action" : ""}`} data-tone={notice.tone} role={notice.tone === "error" ? "alert" : "status"}>
    {action ? <span>{notice.content}</span> : notice.content}{action}
  </p>;
}

/** A loading or failure line for a section, with Try again after a failure. */
export function LoadState({ loading, error, label, onRetry }: { loading: boolean; error: string; label: string; onRetry: () => void }) {
  if (error) return <Notice notice={{ tone: "error", content: error }} action={<button className="ui-button" type="button" onClick={onRetry}>Try again</button>} />;
  return loading ? <p className="ui-status settings-notice ch-notice" role="status">Loading {label}...</p> : null;
}

/**
 * A modal dialog on Core's backdrop. Core's focus handling traps Tab inside, returns focus on close and closes on Escape
 * unless `busy`. Focus starts on the title, so a screen reader reads the dialog from the top.
 */
export function Dialog({ title, busy, onClose, children, className }: { title: string; busy: boolean; onClose: () => void; children: ReactNode; className?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const ids = useId();
  useModalFocus(ref, true, busy, onClose);
  return <div className="dialog-backdrop">
    <div ref={ref} className={className ? `ch-dialog ${className}` : "ch-dialog"} role="dialog" aria-modal="true" aria-labelledby={`${ids}title`} tabIndex={-1}>
      <h2 id={`${ids}title`} tabIndex={-1} data-modal-initial-focus>{title}</h2>
      {children}
    </div>
  </div>;
}
