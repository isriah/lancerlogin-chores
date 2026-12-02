// /settings/chores, Admin only: switching Chores on and Preview chores, the schedule, who gets chores, the Discord channel, and
// both setup cards. Each card saves only its own fields with the shared revision, so a save in one card keeps unsaved edits
// in another. People matching is Core's: this page only points to it.
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { AppLink, type DashboardNavigate } from "@lancerlogin/module-sdk/dashboard";
import { RequestError, adminRoute, errorText, request } from "./chores-http.ts";
import { integrationsLabel, integrationsPath } from "./chores-model.ts";
import {
  addLabel, addPrompt, availableLabels, cardBody, catalogText, refreshText, channelGroups, chips, configurationLabel, configurationPath, discordLabel, discordPath,
  blockTip, joinOffset, kioskTip, labelsLabel, noticeTip, warnTip, labelsPath, listsTip, meetingExample, neverTip, offsetLimit, offsetProblem, pairTip, removeLabel, replaceTip,
  reportingStartText, savedChannelLabel, savedKey, sameIds, scheduleProblem, scheduleTip, splitOffset, weekText,
  type CardId, type Channel, type ChannelsReply, type ChipList, type Label, type RefreshReply, type Settings,
} from "./chores-settings-model.ts";
import { DatabasesCard, WriteCheckCard, useSetupStatus } from "./chores-setup";
import { InfoTip } from "./chores-info-tip";
import { PreviewChoresDialog } from "./chores-preview";
import { LoadState, Notice, Pill } from "./chores-ui";

type Navigate = DashboardNavigate;
type CardProps = { settings: Settings; onSaved: (settings: Settings) => void; onReload: () => void; navigate: Navigate };
type CardNotice = { tone: "success" | "error"; text: string; key: number; stale: boolean };

/** A card's draft, reset only when that card's own saved values change. */
function useDraft<T>(card: CardId, settings: Settings, pick: (settings: Settings) => T) {
  const [draft, setDraft] = useState(() => pick(settings));
  const key = savedKey(card, settings);
  useEffect(() => setDraft(pick(settings)), [key]);
  return [draft, setDraft] as const;
}

/** Saving one card: the PUT with only its fields, and the refusal's message and field. */
function useCardSave(card: CardId, { settings, onSaved }: CardProps) {
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<CardNotice>();
  const [invalid, setInvalid] = useState<string>();
  async function save(draft: Partial<Record<string, unknown>>, success: string) {
    if (busy) return;
    setBusy(true); setNotice(undefined); setInvalid(undefined);
    try {
      onSaved(await request<Settings>(`${adminRoute}/settings`, "PUT", cardBody(card, settings.revision, draft)));
      setNotice({ tone: "success", text: success, key: Date.now(), stale: false });
    } catch (caught) {
      const stale = caught instanceof RequestError && caught.status === 409;
      if (caught instanceof RequestError && caught.field) setInvalid(caught.field);
      setNotice({ tone: "error", text: errorText(caught, "Settings could not be saved."), key: Date.now(), stale });
    } finally { setBusy(false); }
  }
  function refuse(field: string, text: string) { setInvalid(field); setNotice({ tone: "error", text, key: Date.now(), stale: false }); }
  return { busy, notice, invalid, save, refuse };
}

function CardNoticeView({ notice, onReload }: { notice: CardNotice | undefined; onReload: () => void }) {
  if (!notice) return null;
  return <Notice notice={{ tone: notice.tone, content: notice.text }} focusKey={notice.key} action={notice.stale ? <button className="ui-button" type="button" onClick={onReload}>Reload settings</button> : undefined} />;
}

function Card({ title, pill, children }: { title: string; pill?: ReactNode; children: ReactNode }) {
  const ids = useId();
  return <section className="ui-card ch-stack" aria-labelledby={`${ids}title`}>
    <div className="ch-card-heading"><h2 id={`${ids}title`}>{title}</h2>{pill}</div>
    {children}
  </section>;
}

function SettingsCard(props: CardProps) {
  const { settings, onReload } = props;
  const [draft, setDraft] = useDraft("chores", settings, (value) => ({ enabled: value.enabled }));
  const { busy, notice, save } = useCardSave("chores", props);
  const [previewing, setPreviewing] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [refreshed, setRefreshed] = useState<{ tone: "success" | "warning" | "error"; text: string; key: number }>();
  async function refresh() {
    setRefreshing(true); setRefreshed(undefined);
    try {
      const reply = await request<RefreshReply>(`${adminRoute}/catalog/refresh`, "POST", {});
      props.onSaved({ ...settings, catalog: reply.catalog });
      setRefreshed({ ...refreshText(reply), key: Date.now() });
    } catch (caught) { setRefreshed({ tone: "error", text: errorText(caught, "The chore list could not be refreshed."), key: Date.now() }); }
    finally { setRefreshing(false); }
  }
  return <Card title="Chores" pill={<Pill label={settings.enabled ? "On" : "Off"} tone={settings.enabled ? "success" : "neutral"} />}>
    {/* The label says what is saved; a change that waits for Save settings is named after it. */}
    <label className="ch-choice"><input type="checkbox" role="switch" checked={draft.enabled} onChange={(event) => setDraft({ ...draft, enabled: event.target.checked })} /><span>Chores is {settings.enabled ? "on" : "off"}{draft.enabled !== settings.enabled && <span className="ch-pending"> · Turns {draft.enabled ? "on" : "off"} when you save</span>}</span></label>
    <CardNoticeView notice={notice} onReload={onReload} />
    <p className="field-help">Preview chores shows who would get which chore at the next required meeting if everyone expected were checked in. It saves nothing.</p>
    <div className="module-actions">
      <button className="ui-button ui-button--primary" type="button" disabled={busy} onClick={() => void save(draft, "Settings saved.")}>{busy ? "Saving..." : "Save settings"}</button>
      <button className="ui-button" type="button" aria-haspopup="dialog" onClick={() => setPreviewing(true)}>Preview chores</button>
      <button className="ui-button" type="button" disabled={refreshing} onClick={() => void refresh()}>{refreshing ? "Refreshing..." : "Refresh from Notion"}</button>
    </div>
    {refreshed ? <Notice notice={{ tone: refreshed.tone, content: refreshed.text }} focusKey={refreshed.key} /> : <p className="field-help">{catalogText(settings.catalog, Date.now())}</p>}
    {previewing && <PreviewChoresDialog onClose={() => setPreviewing(false)} />}
  </Card>;
}

function ScheduleCard(props: CardProps) {
  const { settings, onReload, navigate } = props;
  const ids = useId();
  const [draft, setDraft] = useDraft("schedule", settings, (value) => ({
    scheduleMode: value.scheduleMode, assignTime: value.assignTime, reassignTime: value.reassignTime, period: value.period,
    assign: splitOffset(value.assignOffsetMinutes), reassign: splitOffset(value.reassignOffsetMinutes),
  }));
  const { busy, notice, invalid, save, refuse } = useCardSave("schedule", props);
  const meeting = draft.scheduleMode === "meeting";
  const problem = meeting ? offsetProblem(draft.assign, draft.reassign) : scheduleProblem(draft.assignTime, draft.reassignTime);
  function submit() {
    if (problem) { refuse(problem.field, problem.text); return; }
    // Only the fields of the mode on screen: the other mode's saved values stay as they are.
    void save(meeting
      ? { scheduleMode: draft.scheduleMode, period: draft.period, assignOffsetMinutes: joinOffset(draft.assign.minutes, draft.assign.after), reassignOffsetMinutes: joinOffset(draft.reassign.minutes, draft.reassign.after) }
      : { scheduleMode: draft.scheduleMode, period: draft.period, assignTime: draft.assignTime, reassignTime: draft.reassignTime }, "Schedule saved.");
  }
  const bad = (field: string) => invalid === field || problem?.field === field;
  const described = (field: string) => problem?.field === field ? `${ids}problem` : undefined;
  const example = meeting ? meetingExample(settings.nextMeeting, joinOffset(draft.assign.minutes, draft.assign.after), joinOffset(draft.reassign.minutes, draft.reassign.after), settings.timeZone) : undefined;
  const offset = (key: "assign" | "reassign", field: "assignOffsetMinutes" | "reassignOffsetMinutes", labelId: string) => <div className="ch-offset">
    <input className="ui-control" type="number" inputMode="numeric" min={0} max={offsetLimit} step={5} required aria-label="Minutes" aria-describedby={[labelId, described(field)].filter(Boolean).join(" ")} aria-invalid={bad(field) || undefined}
      value={Number.isFinite(draft[key].minutes) ? draft[key].minutes : ""} onChange={(event) => setDraft({ ...draft, [key]: { ...draft[key], minutes: event.target.value === "" ? Number.NaN : Number(event.target.value) } })} />
    <span>min</span>
    <select className="ui-control ui-native-select" aria-label="Before or after the meeting starts" aria-describedby={labelId} value={draft[key].after ? "after" : "before"} onChange={(event) => setDraft({ ...draft, [key]: { ...draft[key], after: event.target.value === "after" } })}>
      <option value="before">before</option>
      <option value="after">after</option>
    </select>
    <span>start</span>
  </div>;
  return <Card title="Schedule">
    <fieldset className="ch-radios ch-sched-mode">
      <legend className="field-label-with-info"><strong>When chores run</strong><InfoTip label="About when chores run">{scheduleTip(settings.timeZone)}{example && <><br /><br /><b>{example}</b></>}</InfoTip></legend>
      <label className="ch-choice"><input type="radio" name={`${ids}mode`} value="fixed" checked={!meeting} onChange={() => setDraft({ ...draft, scheduleMode: "fixed" })} /><span>At fixed times of day</span></label>
      <label className="ch-choice"><input type="radio" name={`${ids}mode`} value="meeting" checked={meeting} onChange={() => setDraft({ ...draft, scheduleMode: "meeting" })} /><span>Relative to the meeting's start time</span></label>
    </fieldset>
    {!meeting && <div className="ch-fields ch-sched-fields">
      <div className="ch-field">
        <span className="field-label-with-info"><label htmlFor={`${ids}assign`}><strong>Assign chores at</strong></label></span>
        <input id={`${ids}assign`} className="ui-control" type="time" required value={draft.assignTime} aria-invalid={bad("assignTime") || undefined} aria-describedby={described("assignTime")} onChange={(event) => setDraft({ ...draft, assignTime: event.target.value })} />
      </div>
      <div className="ch-field">
        <span className="field-label-with-info"><label htmlFor={`${ids}reassign`}><strong>Replace absent members at</strong></label><InfoTip label="About replacing absent members">{replaceTip}</InfoTip></span>
        <input id={`${ids}reassign`} className="ui-control" type="time" required value={draft.reassignTime} aria-invalid={bad("reassignTime") || undefined} aria-describedby={described("reassignTime")} onChange={(event) => setDraft({ ...draft, reassignTime: event.target.value })} />
      </div>
    </div>}
    {meeting && <div className="ch-fields ch-sched-fields">
      <div className="ch-field" role="group" aria-labelledby={`${ids}off-assign`}>
        <span className="field-label-with-info"><strong id={`${ids}off-assign`}>Assign chores</strong></span>
        {offset("assign", "assignOffsetMinutes", `${ids}off-assign`)}
      </div>
      <div className="ch-field" role="group" aria-labelledby={`${ids}off-reassign`}>
        <span className="field-label-with-info"><strong id={`${ids}off-reassign`}>Replace absent members</strong><InfoTip label="About replacing absent members">{replaceTip}</InfoTip></span>
        {offset("reassign", "reassignOffsetMinutes", `${ids}off-reassign`)}
      </div>
    </div>}
    <div className="ch-fields">
      <div className="ch-field">
        <label htmlFor={`${ids}period`}><strong>Crew</strong></label>
        <select id={`${ids}period`} className="ui-control ui-native-select" value={draft.period} aria-invalid={invalid === "period" || undefined} onChange={(event) => setDraft({ ...draft, period: event.target.value === "day" ? "day" : "week" })}>
          <option value="week">Same crew all week (Monday to Sunday)</option>
          <option value="day">New crew every meeting day</option>
        </select>
      </div>
    </div>
    {problem && <p className="field-help ch-field-error" id={`${ids}problem`}>{problem.text}</p>}
    <p className="field-help">{weekText(settings.weekMeetings, settings.enabled, settings.timeZone)}</p>
    <p className="field-help">{reportingStartText(settings.reportingStartDate)} Change it in <AppLink href={configurationPath} navigate={navigate}>{configurationLabel}</AppLink>.</p>
    <CardNoticeView notice={notice} onReload={onReload} />
    <div className="module-actions"><button className="ui-button ui-button--primary" type="button" disabled={busy} onClick={submit}>{busy ? "Saving..." : "Save schedule"}</button></div>
  </Card>;
}

function ChipField({ list, title, tip, tipLabel, addLabel: addAria, ids, labels, lists, onChange, disabled }: {
  list: ChipList; title: string; tip: string; tipLabel: string; addLabel: string; ids: string; labels: readonly Label[];
  lists: { excludedLabelIds: readonly string[]; teamLabelIds: readonly string[] }; onChange: (lists: { excludedLabelIds: string[]; teamLabelIds: string[] }) => void; disabled: boolean;
}) {
  const select = useRef<HTMLSelectElement>(null);
  const chosen = chips(lists[list], labels);
  const available = availableLabels(labels, lists.excludedLabelIds, lists.teamLabelIds);
  const missing = chosen.some((chip) => chip.missing);
  return <div className="ch-field">
    <span className="field-label-with-info"><strong id={`${ids}${list}`}>{title}</strong><InfoTip label={tipLabel}>{tip}</InfoTip></span>
    <div className="report-filter-chips ch-chips" role="group" aria-labelledby={`${ids}${list}`}>
      {chosen.length ? chosen.map((chip) => <span className="report-filter-chip-group" key={chip.id}>
        <span className={`ui-button report-filter-chip${chip.missing ? " ch-chip-missing" : ""}`}>{chip.name}{chip.archived && " (archived)"}</span>
        <button className="ui-button report-filter-chip-remove" type="button" disabled={disabled} aria-label={`Remove ${chip.missing ? "the deleted label" : chip.name}`} onClick={() => { onChange(removeLabel(lists, list, chip.id)); select.current?.focus(); }}>×</button>
      </span>) : <span className="field-help">None</span>}
    </div>
    {missing && <p className="field-help ch-field-error">A label chosen here no longer exists. Remove it, then save.</p>}
    <select ref={select} className="ui-control ui-native-select ch-add" aria-label={addAria} value="" disabled={disabled || !available.length} onChange={(event) => { if (event.target.value) onChange(addLabel(lists, list, event.target.value)); }}>
      <option value="">{addPrompt(available.length)}</option>
      {available.map((label) => <option key={label.id} value={label.id}>{label.name}</option>)}
    </select>
  </div>;
}

function WhoCard(props: CardProps) {
  const { settings, onReload, navigate } = props;
  const ids = useId();
  const [draft, setDraft] = useDraft("who", settings, (value) => ({ excludedLabelIds: [...value.excludedLabelIds], teamLabelIds: [...value.teamLabelIds], pairTeams: value.pairTeams }));
  const { busy, notice, save } = useCardSave("who", props);
  const [labels, setLabels] = useState<readonly Label[]>();
  const [labelsError, setLabelsError] = useState("");
  async function loadLabels() {
    setLabelsError("");
    try { setLabels((await request<{ labels: readonly Label[] }>(`${adminRoute}/labels`)).labels); }
    catch (caught) { setLabelsError(errorText(caught, "Labels could not be loaded.")); }
  }
  useEffect(() => { void loadLabels(); }, []);
  const changed = !sameIds(draft.excludedLabelIds, settings.excludedLabelIds) || !sameIds(draft.teamLabelIds, settings.teamLabelIds) || draft.pairTeams !== settings.pairTeams;
  return <Card title="Who gets chores and how they're paired">
    <LoadState loading={!labels && !labelsError} error={labelsError} label="labels" onRetry={() => void loadLabels()} />
    {labels && <>
      <ChipField list="excludedLabelIds" title="Never assign members with these labels" tip={neverTip} tipLabel="About never assigning" addLabel="Add a label whose members never get chores" ids={ids} labels={labels} lists={draft} onChange={(lists) => setDraft({ ...draft, ...lists })} disabled={busy} />
      <label className="ch-choice"><input type="checkbox" checked={draft.pairTeams} disabled={busy} onChange={(event) => setDraft({ ...draft, pairTeams: event.target.checked })} /><span>Pair members from different teams on chores that need two or more people</span></label>
      {draft.pairTeams
        ? <ChipField list="teamLabelIds" title="Pair across these teams" tip={pairTip} tipLabel="About pairing across teams" addLabel="Add a team label" ids={ids} labels={labels} lists={draft} onChange={(lists) => setDraft({ ...draft, ...lists })} disabled={busy} />
        : <p className="field-help">Pairing is off, so members are picked by turn only.{draft.teamLabelIds.length ? " The team labels stay saved for when it's back on." : ""}</p>}
      <p className="field-help ch-label-foot">Labels are managed in <AppLink href={labelsPath} navigate={navigate}>{labelsLabel}</AppLink>.<InfoTip label="About the two label lists">{listsTip}</InfoTip></p>
      {changed && <p className="field-help ch-pending">Not saved yet.</p>}
    </>}
    <CardNoticeView notice={notice} onReload={onReload} />
    <div className="module-actions"><button className="ui-button ui-button--primary" type="button" disabled={busy || !labels} onClick={() => void save(draft, "Saved who gets chores.")}>{busy ? "Saving..." : "Save"}</button></div>
  </Card>;
}

function KioskCard(props: CardProps) {
  const { settings, onReload } = props;
  const ids = useId();
  const [draft, setDraft] = useDraft("kiosk", settings, (value) => ({ kioskNotice: value.kioskNotice, gateMode: value.gateMode }));
  const { busy, notice, save } = useCardSave("kiosk", props);
  const options: { value: Settings["gateMode"]; label: string; tip?: string }[] = [
    { value: "off", label: "Let them check out" },
    { value: "warn", label: "Remind them", tip: warnTip },
    { value: "block", label: "Don't let them check out", tip: blockTip },
  ];
  return <Card title="At the kiosk">
    <span className="field-label-with-info"><label className="ch-choice"><input type="checkbox" role="switch" checked={draft.kioskNotice} disabled={busy} onChange={(event) => setDraft({ ...draft, kioskNotice: event.target.checked })} /><span>Show members their chore when they check in</span></label><InfoTip label="About the check-in notice">{noticeTip}</InfoTip></span>
    <fieldset className="ch-radios">
      <legend className="field-label-with-info"><strong>When a member checks out before their chore is Done</strong><InfoTip label="About checking out">{kioskTip}</InfoTip></legend>
      {options.map((option) => <span className="field-label-with-info" key={option.value}>
        <label className="ch-choice"><input type="radio" name={`${ids}gate`} value={option.value} checked={draft.gateMode === option.value} disabled={busy} onChange={() => setDraft({ ...draft, gateMode: option.value })} /><span>{option.label}</span></label>
        {option.tip && <InfoTip label={`About ${option.label.toLowerCase()}`}>{option.tip}</InfoTip>}
      </span>)}
    </fieldset>
    <CardNoticeView notice={notice} onReload={onReload} />
    <div className="module-actions"><button className="ui-button ui-button--primary" type="button" disabled={busy} onClick={() => void save(draft, "Kiosk settings saved.")}>{busy ? "Saving..." : "Save"}</button></div>
  </Card>;
}

function DiscordCard(props: CardProps) {
  const { settings, onReload, navigate } = props;
  const ids = useId();
  const [draft, setDraft] = useDraft("discord", settings, (value) => ({ discordChannelId: value.discordChannelId }));
  const { busy, notice, invalid, save } = useCardSave("discord", props);
  const [reply, setReply] = useState<ChannelsReply>();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const inFlight = useRef(false);
  const lastRead = useRef(0);

  /** Read the server's channels. Called when the card opens and each time the dropdown is opened. */
  async function loadChannels() {
    if (inFlight.current || Date.now() - lastRead.current < 1500) return;
    inFlight.current = true; setLoading(true); setError("");
    try { setReply(await request<ChannelsReply>(`${adminRoute}/discord/channels`)); }
    catch (caught) { setError(errorText(caught, "Discord did not answer. Try again in a minute.")); }
    finally { inFlight.current = false; lastRead.current = Date.now(); setLoading(false); }
  }
  useEffect(() => { void loadChannels(); }, []);

  const value = draft.discordChannelId ?? "";
  const channels: readonly Channel[] | undefined = reply?.connected ? reply.channels : undefined;
  const listed = Boolean(channels?.some((channel) => channel.id === value));
  const pill = error ? <Pill label="Not answering" tone="error" /> : reply ? reply.connected ? <Pill label="Connected" tone="success" /> : <Pill label="Not connected" tone="neutral" /> : undefined;
  const integrations = <AppLink href={discordPath} navigate={navigate}>{discordLabel}</AppLink>;
  return <Card title="Discord" pill={pill}>
    {reply && !reply.connected && <Notice notice={{ tone: "warning", content: <>Discord isn't connected. Connect it in {integrations}, then choose a channel here.</> }} />}
    {error && <Notice notice={{ tone: "error", content: <>{error} Check the connection in {integrations}.</> }} action={<button className="ui-button" type="button" disabled={loading} onClick={() => { lastRead.current = 0; void loadChannels(); }}>Try again</button>} />}
    <div className="ch-field">
      <label htmlFor={`${ids}channel`}><strong>Post chores in</strong></label>
      <select id={`${ids}channel`} className="ui-control ui-native-select" value={value} disabled={busy} aria-invalid={invalid === "discordChannelId" || undefined} aria-describedby={`${ids}channel-help`} aria-busy={loading || undefined}
        onMouseDown={() => void loadChannels()} onFocus={() => void loadChannels()} onChange={(event) => setDraft({ discordChannelId: event.target.value || null })}>
        {loading
          ? <option value={value}>Loading channels…</option>
          : <>
            <option value="">Don't post in Discord</option>
            {value && !listed && <option value={value}>{savedChannelLabel(value, channels)}</option>}
            {channels && channelGroups(channels).map((group) => group.category === null
              ? group.channels.map((channel) => <option key={channel.id} value={channel.id}>{channel.label}</option>)
              : <optgroup key={group.category} label={group.category}>{group.channels.map((channel) => <option key={channel.id} value={channel.id}>{channel.label}</option>)}</optgroup>)}
          </>}
      </select>
      <span className="field-help" id={`${ids}channel-help`}>The list is read from Discord each time you open it, so new or renamed channels show straight away.</span>
    </div>
    <p className="field-help">Posts once when chores are assigned, with a link to each chore, and mentions only the assigned members. After the replacement pass, a reply lists only what changed. Uses the Discord connection in {integrations}.</p>
    <CardNoticeView notice={notice} onReload={onReload} />
    <div className="module-actions"><button className="ui-button ui-button--primary" type="button" disabled={busy || loading} onClick={() => void save(draft, draft.discordChannelId ? "Discord channel saved." : "Chores won't post in Discord.")}>{busy ? "Saving..." : "Save"}</button></div>
  </Card>;
}

/** People matching moved to Core, so every plugin shares one list. This card only says where it lives. */
function PeopleCard() {
  const ids = useId();
  return <section className="ui-card ch-stack" aria-labelledby={`${ids}title`}>
    <div className="ch-card-heading"><h2 id={`${ids}title`}>People</h2></div>
    <p className="field-help ch-notice">Chores assigns a chore to a member's Notion account. Which member is which account is kept by LancerLogin itself, from the Notion People database: <a href={integrationsPath}>open {integrationsLabel}</a> to choose that database, see who is matched and run a sync.</p>
  </section>;
}

export function ChoresSettings({ openSetup, navigate }: { openSetup: () => void; navigate: Navigate }) {
  const { status, setStatus, error, loading, load } = useSetupStatus();
  const [settings, setSettings] = useState<Settings>();
  const [settingsError, setSettingsError] = useState("");
  async function loadSettings() { setSettingsError(""); try { setSettings(await request<Settings>(`${adminRoute}/settings`)); } catch (caught) { setSettingsError(errorText(caught, "Settings could not be loaded.")); } }
  useEffect(() => { void loadSettings(); }, []);
  const card = settings && { settings, onSaved: setSettings, onReload: () => void loadSettings(), navigate };
  return <section className="settings-page ch-stack" aria-labelledby="chores-settings-title">
    <div className="page-intro"><h1 id="chores-settings-title">Chores</h1><p>Chores assigns rotating shop chores to the members expected at required meetings, writes them to the Chore log in Notion and posts them in Discord.</p></div>
    <LoadState loading={!settings && !settingsError} error={settingsError} label="settings" onRetry={() => void loadSettings()} />
    {card && <>
      <SettingsCard {...card} />
      <ScheduleCard {...card} />
      <WhoCard {...card} />
      <DiscordCard {...card} />
      <KioskCard {...card} />
    </>}
    <LoadState loading={loading && !status} error={error} label="the Notion connection" onRetry={() => void load()} />
    {status && <>
      <PeopleCard />
      <DatabasesCard status={status} onStatus={setStatus} heading="card" />
      <WriteCheckCard status={status} onStatus={setStatus} heading="card" />
    </>}
    <div className="module-actions"><button className="settings-setup-link" type="button" onClick={openSetup}>Open setup</button></div>
  </section>;
}
