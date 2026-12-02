// /chores, Today's chores, for Admins and Operators: today's run, the assignments grouped by chore, and the dialogs to
// reassign one slot, run the replacement now, preview the Discord message and post an updated list. The words live in chores-today-model.ts.
import { Fragment, useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import { AppLink, type DashboardNavigate, type DashboardRole } from "@lancerlogin/module-sdk/dashboard";
import { RequestError, adminRoute, errorText, request } from "./chores-http.ts";
import {
  assignmentLine, catalogueSummary, checkedInText, choreLogLine, choresSettingsPath, clockText, crewText, discordLine, groupAssignments,
  listBlock, listIntro, nextMeetingText, reshuffleText, reshuffledText, notCheckedIn, notionIntegrationsLabel, optionLabel, personCell, previewBlocks, previewStatus,
  replacementLine, rowAction, runPill, safeUrl, statusPills, summaryTiles, timeRange, todayStage, unmatchedText,
  gatePill, type Assignment, type PassName, type ReassignOptions, type Reshuffled, type Segment, type Today,
} from "./chores-today-model.ts";
import { Dialog, LoadState, Notice, Pill, type NoticeValue } from "./chores-ui";

const todayRoute = `${adminRoute}/today`;
const integrationsPath = "/settings/integrations";

type Navigate = DashboardNavigate;
type OpenDialog = { readonly kind: "reassign"; readonly row: Assignment } | { readonly kind: "release"; readonly row: Assignment } | { readonly kind: "preview" } | { readonly kind: "replace" } | { readonly kind: "list" } | { readonly kind: "reshuffle" };

function ChoreName({ name, url }: { name: string; url: string | null }) {
  const safe = safeUrl(url);
  return safe ? <a href={safe} target="_blank" rel="noreferrer">{name}</a> : <>{name}</>;
}

/** The page polls while something is about to change (writing to Notion, posting to Discord), and slowly otherwise. */
function pollMs(today: Today | undefined): number {
  if (!today) return 0;
  const busy = [today.assign, today.reassign].some((pass) => pass && (pass.status === "planned" || pass.status === "delivering" || pass.discord.state === "pending")) || today.listPost?.state === "pending";
  return busy ? 15_000 : 120_000;
}

export function ChoresToday({ role, navigate }: { role: DashboardRole; navigate: Navigate }) {
  const [today, setToday] = useState<Today>();
  const [loadError, setLoadError] = useState("");
  const [result, setResult] = useState<{ notice: NoticeValue; key: number }>();
  const [busy, setBusy] = useState<"assign" | PassName | null>(null);
  const [dialog, setDialog] = useState<OpenDialog>();
  const sequence = useRef(0);
  const admin = role === "admin";

  async function load() {
    const version = ++sequence.current;
    try { const next = await request<Today>(todayRoute); if (version === sequence.current) { setToday(next); setLoadError(""); } }
    catch (caught) { if (version === sequence.current) setLoadError(errorText(caught, "Today's chores could not be loaded.")); }
  }
  /** Take a reply from an action as the newest state, so a slower poll that started earlier can't overwrite it. */
  function accept(next: Today) { sequence.current += 1; setToday(next); setLoadError(""); }

  useEffect(() => { void load(); }, []);
  const quiet = useRef(false);
  quiet.current = Boolean(dialog || busy);
  const every = pollMs(today);
  useEffect(() => {
    if (!every) return;
    const timer = window.setInterval(() => { if (!document.hidden && !quiet.current) void load(); }, every);
    return () => window.clearInterval(timer);
  }, [every]);

  async function act(kind: "assign" | PassName, path: string, body: Record<string, unknown>, success: string) {
    if (!today || busy) return;
    setBusy(kind); setResult(undefined);
    try { accept(await request<Today>(path, "POST", body)); setResult({ notice: { tone: "success", content: success }, key: Date.now() }); }
    catch (caught) {
      setResult({ notice: { tone: "error", content: errorText(caught, "That did not work. Try again.") }, key: Date.now() });
      if (caught instanceof RequestError && caught.status === 409) void load();
    } finally { setBusy(null); }
  }
  const runAssign = () => act("assign", `${todayRoute}/assign`, { date: today!.date }, "Chores were assigned.");
  const retry = (pass: PassName) => act(pass, `${todayRoute}/retry-discord`, { date: today!.date, pass }, "Discord was asked again.");

  const intro = <div className="page-intro"><h1 id="chores-today-title">Today's chores</h1><p>{today ? `${today.weekday}. ` : ""}Chores are picked from the members expected at today's required meeting, and anyone not checked in by the replacement time is replaced.</p></div>;
  if (!today) return <section className="settings-page ch-stack" aria-labelledby="chores-today-title">{intro}<LoadState loading={!loadError} error={loadError} label="today's chores" onRetry={() => void load()} /></section>;

  const stage = todayStage(today);
  return <section className="settings-page ch-stack" aria-labelledby="chores-today-title">
    {intro}
    {loadError && <Notice notice={{ tone: "error", content: loadError }} action={<button className="ui-button" type="button" onClick={() => void load()}>Try again</button>} />}
    {!today.enabled && <p className="ui-status settings-notice ch-notice" data-tone="warning" role="status">Chores is off, so nothing is assigned. {admin ? <>Turn it on in <AppLink href={choresSettingsPath} navigate={navigate}>Settings &gt; Chores</AppLink>.</> : "An Admin can turn it on in Settings > Chores."}</p>}
    {today.notionProblem
      ? <p className="ui-status settings-notice ch-notice" data-tone="error" role="alert">{today.notionProblem}{admin && <> <AppLink href={choresSettingsPath} navigate={navigate}>Open Settings &gt; Chores</AppLink>.</>}</p>
      : null}
    {today.missedOptionMissing && <p className="ui-status settings-notice ch-notice" data-tone="warning" role="status">Past chores left undone can't be marked Missed yet. {admin ? <>Add the Missed option to the Chore log's Status column in <AppLink href={choresSettingsPath} navigate={navigate}>Settings &gt; Chores</AppLink>.</> : "An Admin can add the Missed option to the Chore log's Status column in Settings > Chores."}</p>}
    {result && <Notice notice={result.notice} focusKey={result.key} />}
    {stage === "off-day"
      ? <NoMeetingCard today={today} />
      : <>
        <RunCard today={today} busy={busy} onAssign={() => void runAssign()} onReplace={() => setDialog({ kind: "replace" })} onPreview={() => setDialog({ kind: "preview" })} onRetry={(pass) => void retry(pass)} onPostList={() => setDialog({ kind: "list" })} onReshuffle={() => setDialog({ kind: "reshuffle" })} />
        {stage === "before" && <CatalogueCard today={today} />}
        {stage !== "before" && <>
          <UnmatchedNotice today={today} admin={admin} navigate={navigate} />
          <AssignmentsCard today={today} onReassign={(row) => setDialog({ kind: "reassign", row })} onRelease={(row) => setDialog({ kind: "release", row })} />
        </>}
      </>}
    {dialog?.kind === "reassign" && <ReassignDialog row={dialog.row} onClose={() => setDialog(undefined)} onDone={(next, text) => { accept(next); setDialog(undefined); setResult({ notice: { tone: "success", content: text }, key: Date.now() }); }} />}
    {dialog?.kind === "release" && <ReleaseDialog today={today} row={dialog.row} onClose={() => setDialog(undefined)} onDone={(next, text) => { accept(next); setDialog(undefined); setResult({ notice: { tone: "success", content: text }, key: Date.now() }); }} onStale={() => void load()} />}
    {dialog?.kind === "replace" && <ReplaceDialog today={today} onClose={() => setDialog(undefined)} onDone={(next) => { accept(next); setDialog(undefined); setResult({ notice: { tone: "success", content: "The replacement ran." }, key: Date.now() }); }} onStale={() => void load()} />}
    {dialog?.kind === "preview" && today.preview && <PreviewDialog today={today} onClose={() => setDialog(undefined)} />}
    {dialog?.kind === "reshuffle" && <ReshuffleDialog today={today} onClose={() => setDialog(undefined)} onDone={(next) => { accept(next); setDialog(undefined); setResult({ notice: { tone: next.reshuffled.unfilled ? "warning" : "success", content: reshuffledText(next.reshuffled) }, key: Date.now() }); }} onStale={() => void load()} />}
    {dialog?.kind === "list" && today.listPreview && <PostListDialog today={today} onClose={() => setDialog(undefined)} onDone={(next) => { accept(next); setDialog(undefined); setResult({ notice: { tone: "success", content: "The updated list will be posted in a minute or two." }, key: Date.now() }); }} onStale={() => void load()} />}
  </section>;
}

function NoMeetingCard({ today }: { today: Today }) {
  const ids = useId();
  return <section className="ui-card ch-stack" aria-labelledby={`${ids}title`}>
    <div className="ch-card-heading"><h2 id={`${ids}title`}>No chores today</h2><Pill label="No required meeting" tone="neutral" /></div>
    <p>Chores are only assigned on days with a required meeting.</p>
    <p className="field-help">{today.nextMeeting ? <>Next: <strong>{today.nextMeeting.label}</strong>, {nextMeetingText(today)}</> : nextMeetingText(today)}</p>
  </section>;
}

function RunCard({ today, busy, onAssign, onReplace, onPreview, onRetry, onPostList, onReshuffle }: { today: Today; busy: "assign" | PassName | null; onAssign: () => void; onReplace: () => void; onPreview: () => void; onRetry: (pass: PassName) => void; onPostList: () => void; onReshuffle: () => void }) {
  const ids = useId();
  const meeting = today.meeting!;
  const pill = runPill(today);
  const discord = discordLine(today);
  return <section className="ui-card ch-stack" aria-labelledby={`${ids}title`}>
    <div className="ch-card-heading"><h2 id={`${ids}title`}>{meeting.title}, {timeRange(meeting.startsAt, meeting.endsAt, today.timeZone)}</h2><Pill label={pill.label} tone={pill.tone} /></div>
    <dl className="ch-summary">{summaryTiles(today).map((tile) => <div key={tile.label}><dt>{tile.label}</dt><dd>{tile.value}</dd></div>)}</dl>
    <dl className="ch-run">
      <div><dt>Assignment</dt><dd>{assignmentLine(today)}</dd></div>
      <div><dt>Replacement</dt><dd>{replacementLine(today)}</dd></div>
      <div><dt>Chore log</dt><dd>{choreLogLine(today)}</dd></div>
      <div><dt>Discord</dt><dd>
        {discord.text}
        {discord.preview && <> · <button className="ch-link-button" type="button" aria-haspopup="dialog" onClick={onPreview}>Preview message</button></>}
        {discord.retry && <> <button className="ui-button ch-inline-button" type="button" disabled={busy !== null} onClick={() => onRetry(discord.retry!)}>{busy === discord.retry ? "Retrying..." : "Retry"}</button></>}
      </dd></div>
    </dl>
    {(today.canRunAssign || today.canRunReassign || today.canPostList || today.canReshuffle) && <div className="module-actions">
      {today.canRunAssign && <button className="ui-button ui-button--primary" type="button" disabled={busy !== null || !today.enabled} onClick={onAssign}>{busy === "assign" ? "Assigning..." : "Run assignment now"}</button>}
      {today.canRunReassign && <button className="ui-button" type="button" aria-haspopup="dialog" disabled={busy !== null || !today.enabled} onClick={onReplace}>Run replacement now</button>}
      {today.canPostList && <button className="ui-button" type="button" aria-haspopup="dialog" disabled={busy !== null} onClick={onPostList}>Post updated list</button>}
      {today.canReshuffle && <button className="ui-button" type="button" aria-haspopup="dialog" disabled={busy !== null} onClick={onReshuffle}>Reshuffle chores</button>}
    </div>}
  </section>;
}

function CatalogueCard({ today }: { today: Today }) {
  const ids = useId();
  return <section className="ui-card ch-stack" aria-labelledby={`${ids}title`}>
    <div className="ch-card-heading"><h2 id={`${ids}title`}>Chores today</h2><span className="field-help">{catalogueSummary(today.chores)}</span></div>
    {today.chores.length
      ? <div className="table-scroll"><table className="data-table ch-table">
        <thead><tr><th scope="col">Chore</th><th scope="col">Area</th><th scope="col">People needed</th></tr></thead>
        <tbody>{today.chores.map((chore) => <tr key={chore.id}><td className="ch-chore"><ChoreName name={chore.name} url={chore.url} /></td><td>{chore.area ?? "–"}</td><td>{chore.peopleNeeded}</td></tr>)}</tbody>
      </table></div>
      : <p className="field-help">No active chore in the Chores database runs today.</p>}
    <p className="field-help">From the Chores database in Notion, read every few hours. Chore names open the chore's Notion page.</p>
  </section>;
}

function UnmatchedNotice({ today, admin, navigate }: { today: Today; admin: boolean; navigate: Navigate }) {
  const text = unmatchedText(today);
  if (!text) return null;
  return <p className="ui-status settings-notice ch-notice" data-tone="warning" role="status">{text} {admin ? <AppLink href={integrationsPath} navigate={navigate}>Match them in {notionIntegrationsLabel}</AppLink> : <>An Admin can match them in {notionIntegrationsLabel}</>}.</p>;
}

function AssignmentsCard({ today, onReassign, onRelease }: { today: Today; onReassign: (row: Assignment) => void; onRelease: (row: Assignment) => void }) {
  const ids = useId();
  const sub = crewText(today);
  const groups = groupAssignments(today.assignments);
  return <section className="ui-card ch-stack" aria-labelledby={`${ids}title`}>
    <div className="ch-card-heading"><h2 id={`${ids}title`}>Assignments</h2>{sub && <span className="field-help">{sub}</span>}</div>
    {groups.length
      ? <div className="table-scroll"><table className="data-table ch-table">
        <thead><tr><th scope="col">Chore</th><th scope="col">Person</th><th scope="col">Checked in</th><th scope="col">Status</th><th scope="col">Done</th><th scope="col"><span className="visually-hidden">Actions</span></th></tr></thead>
        <tbody>{groups.map((group) => <Fragment key={group.choreId}>{group.rows.map((row, index) => {
          const person = personCell(row, today);
          const pill = statusPills[row.status];
          const action = rowAction(row);
          const gate = gatePill(row, today.timeZone);
          return <tr key={row.id} className={index === 0 ? "ch-group-start" : undefined}>
            {index === 0 && <th scope="rowgroup" className="ch-chore" rowSpan={group.rows.length}><ChoreName name={group.choreName} url={group.choreUrl} /></th>}
            <td className={person.muted ? "ch-muted" : undefined}>
              {person.struck ? <s>{person.name}</s> : person.name}
              {row.noNotionAccount && <span className="ch-mini-pill ui-status" data-tone="warning">No Notion account</span>}
              {gate && <span className="ch-mini-pill ui-status" data-tone={gate.tone}>{gate.label}</span>}
              {person.sub && <span className="ch-sub">{person.sub}</span>}
            </td>
            <td>{checkedInText(row)}</td>
            <td><Pill label={pill.label} tone={pill.tone} /></td>
            <td>{row.done ? "Yes" : "–"}</td>
            <td><span className="ch-row-actions">
              {action && <button className="ui-button" type="button" aria-haspopup="dialog" aria-label={action.ariaLabel} onClick={() => onReassign(row)}>{action.label}</button>}
              {row.canRelease && <button className="ui-button" type="button" aria-haspopup="dialog" aria-label={`Release ${row.memberName ?? "this member"} from ${row.choreName}`} onClick={() => onRelease(row)}>Release</button>}
            </span></td>
          </tr>;
        })}</Fragment>)}</tbody>
      </table></div>
      : <p className="field-help">No chore was assigned today.</p>}
    <p className="field-help">"Done" is read from the Chore log every few minutes during the meeting. Chore names open the chore's Notion page.</p>
  </section>;
}

function ReassignDialog({ row, onClose, onDone }: { row: Assignment; onClose: () => void; onDone: (today: Today, text: string) => void }) {
  const ids = useId();
  const [options, setOptions] = useState<ReassignOptions>();
  const [loadError, setLoadError] = useState("");
  const [mode, setMode] = useState<"auto" | "choose">("auto");
  const [chosen, setChosen] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [stale, setStale] = useState<{ text: string; key: number }>();
  const fill = row.status === "unfilled";
  const choreName = options?.choreName ?? row.choreName;
  const holder = options ? options.holder : fill ? null : row.memberName;

  async function load() {
    setLoadError("");
    try {
      const next = await request<ReassignOptions>(`${todayRoute}/reassign-options?assignment=${encodeURIComponent(row.id)}`);
      setOptions(next); setMode("auto"); setChosen(next.suggested?.memberId ?? next.options[0]?.memberId ?? "");
    } catch (caught) { setOptions(undefined); setLoadError(errorText(caught, "The people who can take this chore could not be loaded.")); }
  }
  useEffect(() => { void load(); }, [row.id]);

  function choose(memberId: string) {
    setChosen(memberId);
    setMode(memberId === options?.suggested?.memberId ? "auto" : "choose");
  }
  function pickForMe() {
    setMode("auto");
    if (options?.suggested) setChosen(options.suggested.memberId);
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!options || busy) return;
    const memberId = mode === "auto" ? options.suggested?.memberId : chosen;
    if (!memberId) return;
    const name = options.options.find((option) => option.memberId === memberId)?.name ?? "the chosen member";
    setBusy(true); setError("");
    try {
      const next = await request<Today>(`${todayRoute}/reassign-slot`, "POST", { assignmentId: options.assignmentId, expectedMemberId: options.expectedMemberId, memberId });
      onDone(next, `${choreName} is now ${name}'s chore today.`);
    } catch (caught) {
      if (caught instanceof RequestError && caught.status === 409) {
        setStale({ text: `This changed while the dialog was open: ${caught.message}`, key: Date.now() });
        await load();
      } else setError(errorText(caught, "The chore could not be reassigned."));
    } finally { setBusy(false); }
  }

  const suggested = options?.suggested ?? null;
  const none = options && !options.options.length;
  return <Dialog title={`${fill ? "Fill" : "Reassign"} ${choreName}`} busy={busy} onClose={onClose}>
    <form className="ch-dialog-form" onSubmit={(event) => void submit(event)}>
      {stale && <Notice notice={{ tone: "warning", content: stale.text }} focusKey={stale.key} />}
      <p>{holder ? `${holder} has ${choreName} today. Choose who does it instead.` : `${choreName} has an open slot today. Choose who does it.`}</p>
      <LoadState loading={!options && !loadError} error={loadError} label="who can take it" onRetry={() => void load()} />
      {none && <p className="field-help">No one can take it right now: every checked-in member who can get chores already has one today.</p>}
      {options && suggested && !none && <fieldset className="ch-radios" disabled={busy}>
        <legend className="visually-hidden">Who does it</legend>
        <label className="ch-choice"><input type="radio" name={`${ids}how`} value="auto" checked={mode === "auto"} onChange={pickForMe} /><span><strong>Pick for me: {suggested.name}</strong><span className="field-help ch-block">The checked-in member with no chore today who has had the fewest chores since the reporting start date.</span></span></label>
        <label className="ch-choice"><input type="radio" name={`${ids}how`} value="choose" checked={mode === "choose"} onChange={() => setMode("choose")} /><span><strong>Choose a person</strong></span></label>
        <select className="ui-control ui-native-select" aria-label="Person" value={chosen} onChange={(event) => choose(event.target.value)}>
          {options.options.map((option) => <option key={option.memberId} value={option.memberId}>{optionLabel(option, suggested)}</option>)}
        </select>
      </fieldset>}
      <p className="field-help">Only members who are checked in and have no chore today are listed. This change is for today only. The Chore log row is updated and Discord gets a reply naming the change.</p>
      {error && <Notice notice={{ tone: "error", content: error }} focusKey={error} />}
      <div className="dialog-actions module-actions">
        <button className="ui-button" type="button" disabled={busy} onClick={onClose}>Cancel</button>
        <button className="ui-button ui-button--primary" type="submit" disabled={busy || !options || !suggested || none || (mode === "choose" && !chosen)}>{busy ? fill ? "Filling..." : "Reassigning..." : fill ? "Fill" : "Reassign"}</button>
      </div>
    </form>
  </Dialog>;
}

function ReleaseDialog({ today, row, onClose, onDone, onStale }: { today: Today; row: Assignment; onClose: () => void; onDone: (today: Today, text: string) => void; onStale: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const name = row.memberName ?? "This member";
  async function release() {
    if (busy) return;
    setBusy(true); setError("");
    try { onDone(await request<Today>(`${todayRoute}/release`, "POST", { date: today.date, memberId: row.memberId }), `${name} can check out.`); }
    catch (caught) { setError(errorText(caught, "The release could not be saved.")); if (caught instanceof RequestError && caught.status === 409) onStale(); }
    finally { setBusy(false); }
  }
  return <Dialog title={`Release ${name}?`} busy={busy} onClose={onClose}>
    <p>{name} can check out at the kiosk today even though {row.choreName} isn't marked Done. The chore stays on today's list.</p>
    {error && <Notice notice={{ tone: "error", content: error }} focusKey={error} />}
    <div className="dialog-actions module-actions">
      <button className="ui-button" type="button" disabled={busy} onClick={onClose}>Cancel</button>
      <button className="ui-button ui-button--primary" type="button" disabled={busy} onClick={() => void release()}>{busy ? "Releasing..." : "Release"}</button>
    </div>
  </Dialog>;
}

function ReplaceDialog({ today, onClose, onDone, onStale }: { today: Today; onClose: () => void; onDone: (today: Today) => void; onStale: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const missing = notCheckedIn(today.assignments);
  async function run() {
    if (busy) return;
    setBusy(true); setError("");
    try { onDone(await request<Today>(`${todayRoute}/reassign`, "POST", { date: today.date })); }
    catch (caught) { setError(errorText(caught, "The replacement could not run.")); if (caught instanceof RequestError && caught.status === 409) onStale(); }
    finally { setBusy(false); }
  }
  return <Dialog title="Run the replacement now?" busy={busy} onClose={onClose}>
    <p>Everyone assigned who isn't checked in right now is replaced by a checked-in member with no chore today. {missing === 0 ? "Every assigned member is checked in." : missing === 1 ? "1 assigned member isn't checked in yet." : `${missing} assigned members aren't checked in yet.`}</p>
    <p>The replacement runs once a day, so it won't run again at {clockText(today.reassignTime)}. You can still reassign single chores afterwards.</p>
    {error && <Notice notice={{ tone: "error", content: error }} focusKey={error} />}
    <div className="dialog-actions module-actions">
      <button className="ui-button" type="button" disabled={busy} onClick={onClose}>Cancel</button>
      <button className="ui-button ui-button--primary" type="button" disabled={busy} onClick={() => void run()}>{busy ? "Running..." : "Run the replacement"}</button>
    </div>
  </Dialog>;
}

function ReshuffleDialog({ today, onClose, onDone, onStale }: { today: Today; onClose: () => void; onDone: (today: Reshuffled) => void; onStale: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const text = reshuffleText(today);
  async function run() {
    if (busy) return;
    setBusy(true); setError("");
    try { onDone(await request<Reshuffled>(`${todayRoute}/reshuffle`, "POST", { date: today.date })); }
    catch (caught) { setError(errorText(caught, "The chores could not be reshuffled.")); if (caught instanceof RequestError && caught.status === 409) onStale(); }
    finally { setBusy(false); }
  }
  return <Dialog title="Reshuffle today's chores?" busy={busy} onClose={onClose}>
    <p>{text.picks}</p>
    <p>{text.effects}</p>
    {error && <Notice notice={{ tone: "error", content: error }} focusKey={error} />}
    <div className="dialog-actions module-actions">
      <button className="ui-button" type="button" disabled={busy} onClick={onClose}>Cancel</button>
      <button className="ui-button ui-button--primary" type="button" disabled={busy} onClick={() => void run()}>{busy ? "Reshuffling..." : "Reshuffle chores"}</button>
    </div>
  </Dialog>;
}

function PostListDialog({ today, onClose, onDone, onStale }: { today: Today; onClose: () => void; onDone: (today: Today) => void; onStale: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const block = listBlock(today)!;
  const intro = listIntro(today);
  async function post() {
    if (busy) return;
    setBusy(true); setError("");
    try { onDone(await request<Today>(`${todayRoute}/post-list`, "POST", { date: today.date })); }
    catch (caught) { setError(errorText(caught, "The updated list could not be posted.")); if (caught instanceof RequestError && caught.status === 409) onStale(); }
    finally { setBusy(false); }
  }
  return <Dialog title="Post the updated list?" busy={busy} onClose={onClose}>
    <p>{intro.where} {intro.pings}</p>
    <div className="ch-discord">
      <strong>{block.heading}</strong>
      {block.lines.map((line, lineIndex) => <div key={lineIndex}>{line.map((segment, index) => <SegmentView key={index} segment={segment} />)}</div>)}
    </div>
    {error && <Notice notice={{ tone: "error", content: error }} focusKey={error} />}
    <div className="dialog-actions module-actions">
      <button className="ui-button" type="button" disabled={busy} onClick={onClose}>Cancel</button>
      <button className="ui-button ui-button--primary" type="button" disabled={busy} onClick={() => void post()}>{busy ? "Posting..." : "Post updated list"}</button>
    </div>
  </Dialog>;
}

function SegmentView({ segment }: { segment: Segment }): ReactNode {
  if (segment.kind === "link") return <a href={segment.url} target="_blank" rel="noreferrer">{segment.text}</a>;
  if (segment.kind === "mention") return <span className="ch-mention">{segment.text}</span>;
  if (segment.kind === "strong") return <strong>{segment.text}</strong>;
  return <>{segment.text}</>;
}

function PreviewDialog({ today, onClose }: { today: Today; onClose: () => void }) {
  const blocks = previewBlocks(today.preview!, today.timeZone);
  return <Dialog title="Discord message" busy={false} onClose={onClose}>
    <p className="field-help">{previewStatus(today)}</p>
    {blocks.map((block, blockIndex) => <div className="ch-discord" key={blockIndex}>
      <strong>{block.heading}</strong>
      {block.lines.map((line, lineIndex) => <div key={lineIndex}>{line.map((segment, index) => <SegmentView key={index} segment={segment} />)}</div>)}
    </div>)}
    <p className="field-help">Only assigned members are mentioned. Members with no Discord account linked are named without a mention. Absent members are named, not pinged.</p>
    <div className="dialog-actions module-actions"><button className="ui-button" type="button" onClick={onClose}>Close</button></div>
  </Dialog>;
}

