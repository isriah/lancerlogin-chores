// Preview chores on Settings > Chores: what the assignment pass would pick right now, as if every expected member were
// checked in. Each open, and each Pick again, asks the server for a fresh draw; nothing is saved.
import { Fragment, useEffect, useState } from "react";
import { adminRoute, errorText, request } from "./chores-http.ts";
import { choreSub, emptyText, hasTeamTags, notPickedText, previewIntro, previewTiles, shortText, showTeams, type Preview } from "./chores-preview-model.ts";
import { safeUrl } from "./chores-today-model.ts";
import { Dialog, Notice } from "./chores-ui";

function ChoreName({ name, url }: { name: string; url: string | null }) {
  const safe = safeUrl(url);
  return safe ? <a href={safe} target="_blank" rel="noreferrer">{name}</a> : <>{name}</>;
}

export function PreviewChoresDialog({ onClose }: { onClose: () => void }) {
  const [preview, setPreview] = useState<Preview>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(true);
  async function load() {
    setBusy(true); setError("");
    try { setPreview(await request<Preview>(`${adminRoute}/preview`, "POST", {})); }
    catch (caught) { setError(errorText(caught, "The preview could not be made.")); }
    finally { setBusy(false); }
  }
  useEffect(() => { void load(); }, []);
  const ready = preview && !preview.empty;
  const notPicked = ready ? notPickedText(preview) : undefined;
  const tagged = ready && hasTeamTags(preview);
  return <Dialog title="Preview chores" busy={false} onClose={onClose} className={ready ? "ch-preview-dialog" : undefined}>
    {error && <Notice notice={{ tone: "error", content: error }} />}
    {!preview && !error && <p className="ui-status settings-notice ch-notice" role="status">Picking...</p>}
    {preview?.empty && <p>{emptyText(preview)}</p>}
    {ready && <>
      <p>{previewIntro(preview)}</p>
      <dl className="ch-summary">{previewTiles(preview).map((tile) => <div key={tile.label}><dt>{tile.label}</dt><dd>{tile.value}</dd></div>)}</dl>
      <div className="table-scroll ch-preview-list" tabIndex={0} aria-label="Picked chores" aria-busy={busy || undefined}>
        <table className="data-table ch-table">
          <thead><tr><th scope="col">Chore</th><th scope="col">Person</th></tr></thead>
          <tbody>{preview.chores.map((chore) => {
            const short = shortText(chore);
            const teams = showTeams(preview, chore);
            return <Fragment key={chore.choreId}>{chore.slots.map((slot, index) => <tr key={index} className={index === 0 ? "ch-group-start" : undefined}>
              {index === 0 && <th scope="rowgroup" className="ch-chore" rowSpan={chore.slots.length}>
                <ChoreName name={chore.name} url={chore.url} />
                {short && <span className="ch-mini-pill ui-status" data-tone="warning">{short}</span>}
                <span className="ch-sub">{choreSub(chore)}</span>
              </th>}
              {slot.name
                ? <td>{slot.name}{teams && slot.teams.map((team) => <span key={team} className="ch-mini-pill ui-status ch-pill-neutral">{team}</span>)}</td>
                : <td className="ch-muted">No one left to pick</td>}
            </tr>)}</Fragment>;
          })}</tbody>
        </table>
      </div>
      {(notPicked || tagged) && <p className="field-help">
        {notPicked && <><b>Not picked:</b> {notPicked} </>}
        {tagged && "Team tags show where pairing across teams applied."}
      </p>}
    </>}
    <div className="module-actions">
      {(ready || error) && <button className="ui-button" type="button" disabled={busy} onClick={() => void load()}>{busy ? "Picking..." : error ? "Try again" : "Pick again"}</button>}
      <button className="ui-button ui-button--primary" type="button" onClick={onClose}>Close</button>
    </div>
  </Dialog>;
}
