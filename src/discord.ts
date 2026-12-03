// Discord through Core's shared connection (`services.discord`): the channel list for settings, one channel's current name,
// and the chores post: sent once, then edited to stay current, with a reply that pings only members newly given a chore.
// Chores keeps no Discord token. Every message names exactly the users it may ping; an edit pings no one.

import { validNotionUrl } from "./notion.ts";

export type DiscordClient = { readonly guildId: string; request<T = Record<string, unknown>>(path: string, init: RequestInit): Promise<{ readonly body: T }> };
export type DiscordService = {
  ready(): Promise<boolean>;
  client(): Promise<DiscordClient>;
  providerStatus(error: unknown): number | undefined;
  retryAfterMs(error: unknown): number | undefined;
};

/** Text (0) and announcement (5) channels can hold the post. Categories (4) only group them. */
const postable = new Set([0, 5]);
const category = 4;

export type Channel = { readonly id: string; readonly name: string; readonly category: string | null };
type RawChannel = { id?: unknown; name?: unknown; type?: unknown; parent_id?: unknown; position?: unknown; guild_id?: unknown };

export const validChannelId = (value: unknown): value is string => typeof value === "string" && /^\d{17,20}$/.test(value);

/**
 * The server's text and announcement channels in Discord's order (category position, then channel position), read live:
 * one Discord request. `connected: false` when Core's Discord connection is not ready.
 */
export async function listChannels(discord: DiscordService): Promise<{ connected: false } | { connected: true; channels: Channel[] }> {
  if (!await discord.ready()) return { connected: false };
  const client = await discord.client();
  const { body } = await client.request<RawChannel[]>(`/guilds/${encodeURIComponent(client.guildId)}/channels`, { method: "GET" });
  const raw = Array.isArray(body) ? body : [];
  const categories = new Map(raw.filter((item) => item.type === category).map((item) => [String(item.id), { name: String(item.name ?? ""), position: Number(item.position) || 0 }]));
  const channels = raw.filter((item) => postable.has(Number(item.type)) && validChannelId(item.id) && typeof item.name === "string").map((item) => {
    const parent = typeof item.parent_id === "string" ? categories.get(item.parent_id) : undefined;
    return { id: String(item.id), name: String(item.name), category: parent?.name ?? null, order: [parent ? parent.position : -1, Number(item.position) || 0] as const };
  });
  channels.sort((a, b) => a.order[0] - b.order[0] || a.order[1] - b.order[1] || a.name.localeCompare(b.name));
  return { connected: true, channels: channels.map(({ order: _order, ...channel }) => channel) };
}

/**
 * One channel as the bot sees it now, or undefined when the bot cannot see it, it is on another server, or it cannot
 * hold the post. One Discord request. Other failures (Discord down, rate limits) throw.
 */
export async function channelInfo(discord: DiscordService, channelId: string): Promise<{ id: string; name: string } | undefined> {
  const client = await discord.client();
  try {
    const { body } = await client.request<RawChannel>(`/channels/${encodeURIComponent(channelId)}`, { method: "GET" });
    if (String(body?.guild_id ?? "") !== client.guildId || !postable.has(Number(body?.type)) || typeof body?.name !== "string") return undefined;
    return { id: channelId, name: body.name };
  } catch (error) {
    const status = discord.providerStatus(error);
    if (status === 403 || status === 404) return undefined;
    throw error;
  }
}

export type PostPerson = { readonly name: string; readonly discordUserId: string | null };
export type PostLine = { readonly choreName: string; readonly url: string | null; readonly people: readonly PostPerson[]; readonly unfilled: number };
export type ReplyChange = { readonly choreName: string; readonly replacement: PostPerson; readonly replaces: string };

/** Discord escapes: a name or chore can't add formatting, mentions or links. */
const escape = (text: string) => text.replace(/[\\*_~`|>\[\]()<@#:]/g, (character) => `\\${character}`).replace(/\s+/g, " ").trim();
const person = (item: PostPerson) => item.discordUserId && /^\d{17,20}$/.test(item.discordUserId) ? `<@${item.discordUserId}>` : escape(item.name);
/** A chore's Chore log row as a link. Any Notion host counts: workspaces now get app.notion.com links. */
const chore = (name: string, url: string | null) => {
  const safe = validNotionUrl(url);
  return safe && !/[<>\s]/.test(safe) ? `[${escape(name)}](<${safe}>)` : escape(name);
};

/** "Chores – Mon Nov 30" for a local date. */
export function postTitle(date: string): string {
  const [year, month, day] = date.split("-").map(Number);
  const at = new Date(Date.UTC(year!, month! - 1, day!, 12));
  return `Chores – ${new Intl.DateTimeFormat("en-US", { timeZone: "UTC", weekday: "short", month: "short", day: "numeric" }).format(at).replace(",", "")}`;
}

/** The updated list's title: "Chores – Mon Nov 30 (updated)". */
export const updatedTitle = (date: string) => `${postTitle(date)} (updated)`;

/** The last line of a post edited after it was first sent: "Updated 3:45 PM", in the installation's time zone. */
export function updatedLine(ms: number, zone: string): string {
  let time: string;
  try { time = new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit", timeZone: zone }).format(ms); }
  catch { time = new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit", timeZone: "UTC" }).format(ms); }
  return `Updated ${time.replace(/ /g, " ")}`;
}

/**
 * The assignment post, or an updated list with `title`, and an optional last line (`footer`). Discord's 2000-character limit
 * is kept by shortening the list with "…N more chores". Only people with a Discord user ID are mentioned; an updated list
 * leaves it off people already pinged.
 */
export function assignmentPost(date: string, lines: readonly PostLine[], title = postTitle(date), footer?: string): { content: string; users: string[] } {
  const users = new Set<string>();
  const rendered = lines.map((line) => {
    for (const item of line.people) if (item.discordUserId && /^\d{17,20}$/.test(item.discordUserId)) users.add(item.discordUserId);
    const people = line.people.map(person).join(", ");
    const missing = line.unfilled ? `${people ? " · " : ""}${line.unfilled} unfilled` : "";
    return `• ${chore(line.choreName, line.url)} – ${people}${missing}`;
  });
  return { content: fit(`**${title}**`, rendered, footer), users: [...users] };
}

/** The reply after a change: only the mentions of members newly given a chore, and nothing else. */
export function mentionsReply(users: readonly string[]): { content: string; users: string[] } | undefined {
  const valid = [...new Set(users.filter((id) => /^\d{17,20}$/.test(id)))].slice(0, 100);
  return valid.length ? { content: valid.map((id) => `<@${id}>`).join(" "), users: valid } : undefined;
}

/** The replacement reply: only what changed. Absent members are named, never pinged. */
export function replacementReply(changes: readonly ReplyChange[], unfilled: readonly { choreName: string; count: number }[]): { content: string; users: string[] } | undefined {
  if (!changes.length && !unfilled.length) return undefined;
  const users = new Set<string>();
  const lines = changes.map((change) => {
    if (change.replacement.discordUserId && /^\d{17,20}$/.test(change.replacement.discordUserId)) users.add(change.replacement.discordUserId);
    return `• ${escape(change.choreName)}: ${person(change.replacement)} replaces ${escape(change.replaces)}`;
  });
  if (unfilled.length) lines.push(`Unfilled: ${unfilled.map((item) => `${escape(item.choreName)} (${item.count})`).join(", ")}`);
  return { content: fit("", lines), users: [...users] };
}

function fit(title: string, lines: readonly string[], footer?: string): string {
  const join = (shown: readonly string[], more: number) => [title, ...shown, ...(more ? [`• …${more} more chore${more === 1 ? "" : "s"}`] : []), footer ?? ""].filter(Boolean).join("\n");
  for (let shown = lines.length; shown >= 0; shown--) {
    const text = join(lines.slice(0, shown), lines.length - shown);
    if (text.length <= 2000) return text;
  }
  return title.slice(0, 2000);
}

/**
 * Send one message. `allowed_mentions` lists exactly the users it may ping. The nonce with `enforce_nonce` makes Discord
 * drop a repeat of the same send for a few minutes, but an unclear result is still never resent on its own.
 */
export async function sendMessage(discord: DiscordService, channelId: string, message: { content: string; users: readonly string[] }, nonce: string, replyTo?: string): Promise<string> {
  const client = await discord.client();
  const { body } = await client.request<{ id?: unknown }>(`/channels/${encodeURIComponent(channelId)}/messages`, {
    method: "POST",
    body: JSON.stringify({
      content: message.content, nonce, enforce_nonce: true,
      allowed_mentions: { parse: [], users: [...message.users].slice(0, 100) },
      ...(replyTo ? { message_reference: { message_id: replyTo, fail_if_not_exists: false } } : {}),
    }),
  });
  const id = String(body?.id ?? "");
  if (!/^\d{17,20}$/.test(id)) throw new Error("Discord did not return the message");
  return id;
}

/**
 * Edit a message Chores sent, in place. Discord never notifies anyone of an edit, and `allowed_mentions` lists nobody, so
 * an edit pings no one even when it adds a mention. Editing the same content twice is harmless.
 */
export async function editMessage(discord: DiscordService, channelId: string, messageId: string, content: string): Promise<void> {
  const client = await discord.client();
  await client.request(`/channels/${encodeURIComponent(channelId)}/messages/${encodeURIComponent(messageId)}`, {
    method: "PATCH",
    body: JSON.stringify({ content, allowed_mentions: { parse: [], users: [] } }),
  });
}
