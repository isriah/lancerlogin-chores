// Notion through Core's shared connection (`services.notion`, SDK 1.8.0): reading the databases' layouts, checking them,
// and every read and write Chores makes. Core holds the token and sends every request; Chores names a binding from its
// manifest and never sees the token. Traps the Part Requests client recorded, still kept here: property IDs must be compared
// decoded; `filter_properties` silently returns rows without the property; a page is created with properties only.
//
// Writes go only through the typed methods of ChoresNotion, and each checks its properties against an allow-list built from
// the checked layout before anything reaches Core. The columns Chores needs are declared in the manifest, and the Admin
// matches them to the database's own columns in Core's table (SDK 1.12.0), so they may have any names; Core reports a
// column deleted or retyped in Notion. Other columns (such as a "Board column" formula) are ignored and never written. The People database is Core's (SDK 1.10.0): Core keeps it in
// step with the roster and Chores reads the matches from Core, so Chores has no People binding and never writes People.
import type { NotionColumnsCheck, NotionService } from "@lancerlogin/module-sdk/api";
import manifest from "./manifest.ts";

/** The bindings declared in the manifest's `notion.bindings`. */
export const bindingIds = ["chores", "log"] as const;
export type BindingId = (typeof bindingIds)[number];
export const requiredBindings: readonly BindingId[] = ["chores", "log"];

export class AppError extends Error {
  readonly code: string;
  /** True when Notion may have created the page. An uncertain create is never sent again automatically. */
  readonly uncertain: boolean;
  readonly details: unknown;
  constructor(message: string, code = "validation", uncertain = false, details?: unknown) {
    super(message);
    this.code = code; this.uncertain = uncertain; this.details = details;
  }
}

type Json = Record<string, any>;
export type Choice = { readonly id: string; readonly name: string };
export type PropertyMapping = { readonly id: string; readonly type: string; readonly options?: readonly Choice[] };
export type SourceSchema<Field extends string> = {
  readonly databaseId: string; readonly dataSourceId: string; readonly name?: string; readonly properties: Readonly<Record<Field, PropertyMapping>>;
};

/** The columns Chores declared for each database in its manifest; Core matches them to the Admin's columns. */
const declaredColumns = (binding: BindingId) => (manifest.notion.bindings.find((item) => item.id === binding)!.columns ?? []) as readonly { readonly id: string; readonly label: string; readonly options?: readonly { readonly id: string; readonly label: string }[] }[];
export const choresFields = ["name", "area", "active", "peopleNeeded", "days", "notes"] as const;
export const logFields = ["name", "date", "chore", "person", "status", "done", "assignedBy"] as const;
/** The Status options Chores writes. Rows written before 1.7.0 may also say Replacement or Reassigned (not checked in). */
export const logStatuses = ["Assigned", "Missed"] as const;

export type ChoresField = (typeof choresFields)[number];
export type LogField = (typeof logFields)[number];
export type LogStatus = (typeof logStatuses)[number];
export type Schema = { readonly chores: SourceSchema<ChoresField>; readonly log: SourceSchema<LogField> };

/** The Chore log properties Chores may write. Done is ticked by members in Notion and only ever read. */
export const logWritable: readonly LogField[] = ["name", "date", "chore", "person", "status", "assignedBy"];

const notionHosts = ["notion.so", "notion.com", "notion.site"];
export const onNotionHost = (hostname: string) => notionHosts.some((host) => hostname === host || hostname.endsWith(`.${host}`));

/** A link to the database from its saved ID. Notion redirects it to wherever the workspace lives. */
export const databaseLink = (databaseId: string) => `https://www.notion.so/${databaseId.replaceAll("-", "")}`;

/** Notion reports the same property ID encoded in some places and plain in others. */
export function decodedId(id: unknown): string {
  try { return decodeURIComponent(String(id)); } catch { return String(id); }
}

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const dashed = (hex: string) => `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;

/** A Notion object ID in its dashed lowercase form, or undefined. */
export function canonicalId(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const hex = value.trim().toLowerCase().replaceAll("-", "");
  return /^[0-9a-f]{32}$/.test(hex) ? dashed(hex) : undefined;
}

/** A Notion link that is safe to store and open: https on Notion's own hosts, no credentials. */
export function validNotionUrl(value: unknown): string | undefined {
  if (typeof value !== "string" || value.length > 2000) return undefined;
  try {
    const url = new URL(value.trim());
    return url.protocol === "https:" && !url.username && !url.password && onNotionHost(url.hostname) ? url.href : undefined;
  } catch { return undefined; }
}

const named = (name: string) => name ? { name: name.trim().slice(0, 200) } : {};

/**
 * One database's layout from Core's column check: each field's Notion property ID and type, and for Status each option's
 * Notion ID under the name Chores uses for it, whatever the option is called in Notion. Throws a schema error naming
 * what the Admin needs to fix, from Core's own words.
 */
export function sourceSchema<Field extends string>(binding: BindingId, fields: readonly Field[], check: NotionColumnsCheck, databaseId: string, name = ""): SourceSchema<Field> {
  const label = binding === "log" ? "Chore log" : "Chores database";
  if (check.problems.length) throw new AppError(`${label}: ${check.messages.join(" ")} Match its columns on this page; nothing was changed.`, "schema");
  const columns = declaredColumns(binding);
  const properties = {} as Record<Field, PropertyMapping>;
  for (const field of fields) {
    const match = check.matches[field];
    if (!match) throw new AppError(`${label}: match the ${columns.find((column) => column.id === field)?.label ?? field} column on this page.`, "schema");
    const declaredOptions = columns.find((column) => column.id === field)?.options;
    const options = declaredOptions?.flatMap((option) => { const found = match.options?.[option.id]; return found ? [{ id: found.id, name: option.label }] : []; });
    properties[field] = { id: match.propertyId, type: match.type, ...(options ? { options } : {}) };
  }
  return { databaseId, dataSourceId: String(check.source.id), ...named(name), properties };
}

/**
 * The property and option IDs Chores verified before Core matched columns (stored in `chores_notion`), for Core's first
 * check of the same database, so a column renamed since then stays matched on upgrade. Nothing for another database.
 */
export function knownColumns(binding: BindingId, previous: Schema | undefined, dataSourceId: string) {
  const source = previous?.[binding] as SourceSchema<string> | undefined;
  if (!source || (canonicalId(source.dataSourceId) ?? source.dataSourceId) !== (canonicalId(dataSourceId) ?? dataSourceId)) return undefined;
  const columns = declaredColumns(binding);
  return Object.fromEntries(Object.entries(source.properties).map(([field, mapping]) => {
    const declared = columns.find((column) => column.id === field)?.options;
    const options = declared && Object.fromEntries(declared.flatMap((option) => { const found = mapping.options?.find((item) => item.name === option.label); return found ? [[option.id, found.id]] : []; }));
    return [field, { propertyId: mapping.id, ...(options ? { options } : {}) }];
  }));
}

/** The Status option to write, by its existing ID. A name that is not already an option is refused, never created. */
export function statusValue(schema: Schema, status: string): Json {
  const option = schema.log.properties.status.options?.find((item) => item.name === status);
  if (!option) throw new AppError("The Chore log's Status options changed. An Admin needs to check the connection.", "schema");
  return { select: { id: option.id } };
}

/** Refuse any Chore log property outside the allow-list, before anything is sent. */
export function assertWritable(schema: Schema, properties: Json): void {
  const allowed = new Set(logWritable.map((field) => decodedId(schema.log.properties[field].id)));
  const keys = Object.keys(properties);
  if (!keys.length || keys.some((key) => !allowed.has(decodedId(key)))) throw new AppError("Chores may not write that Notion property.", "write_not_allowed");
}

const statusMessage = (status: number) => status === 401 ? "Notion rejected the token saved in Core. An Admin needs to save a new one in Settings > Integrations > Notion."
  : status === 403 ? "Core's Notion connection lacks permission. Check its capabilities: Read content, Insert content, Update content and Read user information."
  : status === 404 ? "Notion cannot open that database or page. Share the database with Core's Notion connection and choose it again."
  : status === 429 ? "Notion is rate limiting requests. Chores will wait and try again."
  : status === 400 ? "Notion rejected the request. An Admin needs to verify the Chores databases again."
  : status === 409 ? "Notion reported a conflict. Check the database before trying again."
  : "Notion did not confirm the operation. Check the database before trying again.";

const codeMessages: Readonly<Record<string, string>> = {
  notion_network: "Could not confirm the Notion response.",
  notion_response: "Notion returned an unreadable response.",
  notion_not_configured: "Core's Notion connection is not set up. An Admin can connect it in Settings > Integrations > Notion.",
  notion_disabled: "Core's Notion connection is turned off. An Admin can turn it on in Settings > Integrations > Notion.",
  notion_unreadable: "The Notion token saved in Core can't be read. An Admin needs to save it again in Settings > Integrations > Notion.",
  notion_unbound: "An Admin has not chosen all of the Chores databases yet.",
  notion_call_limit: "This request reached its limit of Notion calls. Try again in a moment.",
  notion_not_declared: "Chores asked Notion for something it did not declare. Nothing was sent.",
  notion_out_of_scope: "That Notion page is not in the database chosen for Chores. Nothing was changed.",
  delivery_paused: "Outbound delivery is paused, so nothing was sent to Notion.",
};

/** Core's HttpError for a write while an Admin's Stop or a restore pauses outbound delivery. */
const deliveryPaused = (error: unknown) => error instanceof Error && !(error instanceof AppError) && (error as { status?: unknown }).status === 409;

/**
 * A failure from `services.notion` as this plugin's AppError: `notion_<status>` for an answer from Notion (Core's shared
 * pause after a rate limit is a 429 too), Core's own code otherwise, and `delivery_paused` for a write Core held back.
 * Undefined for anything else, which the caller rethrows. Messages are fixed: nothing from Notion's reply.
 */
export function notionFailure(notion: NotionService, error: unknown): AppError | undefined {
  if (error instanceof AppError) return error;
  const code = notion.errorCode(error);
  if (code === undefined) return deliveryPaused(error) ? new AppError(codeMessages.delivery_paused!, "delivery_paused") : undefined;
  const status = notion.providerStatus(error);
  const retryAfterMs = notion.retryAfterMs(error);
  // An answer that arrived but could not be read carries Notion's 2xx status; its code says more than the status.
  const answered = status !== undefined && (status < 200 || status >= 300);
  const normalized = answered ? `notion_${status}` : code;
  const message = answered ? statusMessage(status) : codeMessages[code] ?? "Notion could not be reached through Core. Try again in a moment.";
  return new AppError(message, normalized, notion.uncertain(error), retryAfterMs && retryAfterMs > 0 ? { retryAfterMs } : undefined);
}

const pageId = (value: string) => {
  const id = canonicalId(value);
  if (!id || !uuidPattern.test(id)) throw new AppError("That is not a Notion page ID.");
  return id;
};

export type QueryPage = { readonly results: readonly Json[]; readonly next?: string };
export type CreatedPage = { readonly id: string; readonly url?: string };

/** Notion requests Core lets one invocation send (`notionCallsPerInvocation` in Core). */
export const notionCallsPerInvocation = 8;

const bindingLabel = (binding: BindingId) => binding === "log" ? "Chore log" : "Chores";

/**
 * Chores' databases through Core's bindings. Each method is one Notion request, except an update or trash of a page Core has
 * not returned in this invocation, which Core checks with one more read first. `spent` counts them that way, so a job can stop
 * before Core's cap. Failures are AppErrors (see notionFailure); an uncertain create is never sent again automatically.
 */
export class ChoresNotion {
  readonly #notion: NotionService;
  readonly #known = new Set<string>();
  #spent = 0;
  constructor(notion: NotionService) { this.#notion = notion; }

  /** Notion requests made through this object so far, page checks included. */
  get spent(): number { return this.#spent; }
  /** Requests left under Core's per-invocation cap. */
  get remaining(): number { return notionCallsPerInvocation - this.#spent; }

  async #call<T>(cost: number, work: () => Promise<T>): Promise<T> {
    this.#spent += cost;
    try { return await work(); }
    catch (error) { throw notionFailure(this.#notion, error) ?? error; }
  }
  #remember(id: unknown) { const canonical = canonicalId(id); if (canonical) this.#known.add(canonical); }
  /** What a write to this page costs: one request, plus Core's page check unless Core returned the page in this invocation. */
  writeCost(id: string): number { return this.#known.has(canonicalId(id) ?? "") ? 1 : 2; }

  /**
   * Both databases' layouts from Core's column checks: two requests. Each failure names its binding, so the page can point
   * at the right table. An unbound binding is refused before its request.
   */
  async readSchema(previous?: Schema): Promise<Schema> {
    const read = async <Field extends string>(binding: BindingId, fields: readonly Field[]) => {
      try {
        const bound = await this.#call(0, () => this.#notion.binding(binding));
        if (!bound) throw new AppError(`Choose the ${bindingLabel(binding)} database first.`, "notion_unbound");
        const check = await this.#call(1, () => this.#notion.columns(binding, { known: knownColumns(binding, previous, bound.dataSourceId) }));
        return sourceSchema(binding, fields, check, bound.databaseId, bound.name);
      } catch (error) { if (error instanceof AppError) (error as AppError & { field?: string }).field = binding; throw error; }
    };
    const chores = await read("chores", choresFields);
    const log = await read("log", logFields);
    if ((canonicalId(chores.dataSourceId) ?? chores.dataSourceId) === (canonicalId(log.dataSourceId) ?? log.dataSourceId)) throw Object.assign(new AppError("The Chores database and the Chore log must be different Notion databases.", "schema"), { field: "log" });
    return { chores, log };
  }

  /**
   * One page of rows, oldest first so paging stays stable as rows are added. Rows carry every property: asking for fewer with
   * `filter_properties` silently returned rows without them. Core refuses a malformed reply rather than reading it as no rows.
   */
  async query(binding: BindingId, pageSize: number, cursor?: string, filter?: Json): Promise<QueryPage> {
    const page = await this.#call(1, () => this.#notion.query(binding, {
      pageSize, ...(cursor ? { cursor } : {}), ...(filter ? { filter } : {}), sorts: [{ timestamp: "created_time", direction: "ascending" }],
    }));
    for (const row of page.results) this.#remember(row?.id);
    return { results: page.results, ...(page.nextCursor ? { next: page.nextCursor } : {}) };
  }

  async #create(properties: Json, children?: readonly Json[]): Promise<CreatedPage> {
    const page = await this.#call(1, () => this.#notion.createPage("log", { properties, ...(children?.length ? { children } : {}) } as never));
    const id = canonicalId(page.id);
    if (!id) throw new AppError("Notion accepted the request, but did not return the new page. Check the database.", "notion_response", true);
    this.#remember(id);
    const url = validNotionUrl(page.url);
    return { id, ...(url ? { url } : {}) };
  }

  /**
   * Create one Chore log row from allow-listed properties, and with a body (`children`, SDK 1.15.0) when given one and Core
   * can send it. Blocks are only ever ones copyBlocks built.
   */
  async createLogRow(schema: Schema, properties: Json, children?: readonly Json[]): Promise<CreatedPage> {
    assertWritable(schema, properties);
    return this.#create(properties, this.canReadBodies ? children?.slice(0, maxBlocks) : undefined);
  }

  /** Whether Core can read a page's body and create a row with one (SDK 1.15.0). An older Core has no `pageContent`. */
  get canReadBodies(): boolean { return typeof (this.#notion as { pageContent?: unknown }).pageContent === "function"; }

  /**
   * The first page of a Chores database row's top-level blocks (SDK 1.15.0): one request, plus Core's page check unless Core
   * returned the row in this invocation. Refused with `notion_not_supported` on an older Core, before anything is sent.
   */
  async choreBody(id: string): Promise<readonly Json[]> {
    const page = pageId(id);
    const reader = (this.#notion as { pageContent?: (binding: string, page: string, input?: { pageSize?: number }) => Promise<{ results: readonly Json[] }> }).pageContent;
    if (typeof reader !== "function") throw new AppError("This version of LancerLogin can't read a chore's checklist.", "notion_not_supported");
    const result = await this.#call(this.writeCost(page), () => reader.call(this.#notion, "chores", page, { pageSize: maxBlocks }));
    return Array.isArray(result?.results) ? result.results : [];
  }

  /** Change allow-listed properties of one Chore log row; nothing else on the page changes. */
  async updateLogRow(schema: Schema, id: string, properties: Json): Promise<void> {
    assertWritable(schema, properties);
    const page = pageId(id);
    await this.#call(this.writeCost(page), () => this.#notion.updatePage("log", page, { properties }));
    this.#remember(page);
  }

  /** One Chore log row. Core refuses a page of any other database. */
  async logPage(id: string): Promise<Json> {
    const page = pageId(id);
    const result = await this.#call(1, () => this.#notion.page("log", page));
    this.#remember(page);
    return result;
  }

  /** Move one Chore log row to Notion's trash. Core sends only the trash flag, so nothing else on the page changes. */
  async trashLogPage(id: string): Promise<void> {
    const page = pageId(id);
    await this.#call(this.writeCost(page), () => this.#notion.trashPage("log", page));
  }

  /** One workspace user, without an email address. */
  async user(id: string): Promise<{ readonly id: string; readonly type: "person" | "bot"; readonly name: string }> {
    const user = pageId(id);
    return this.#call(1, () => this.#notion.users.get(user));
  }
}

/** Notion takes at most 100 blocks in one create. */
export const maxBlocks = 100;
/** The most JSON a checklist copy may take in a create. */
export const maxBodyBytes = 50_000;
const copyable = new Set(["paragraph", "heading_1", "heading_2", "heading_3", "bulleted_list_item", "numbered_list_item", "to_do"]);
const colorName = (value: unknown) => typeof value === "string" && /^[a-z_]{1,30}$/.test(value) ? value : undefined;

/** One rich-text part as plain text with its formatting and an https/http link, never a mention or equation object. */
function textPart(part: Json): Json[] {
  const raw = part?.type === "text" ? part?.text?.content ?? part?.plain_text : part?.plain_text;
  const content = typeof raw === "string" ? raw.slice(0, 2000) : "";
  if (!content) return [];
  const href = part?.type === "text" ? part?.text?.link?.url : part?.href;
  const link = typeof href === "string" && href.length <= 2000 && /^https?:\/\//i.test(href) ? { link: { url: href } } : {};
  const given = part?.annotations ?? {};
  const annotations = {
    bold: given.bold === true, italic: given.italic === true, strikethrough: given.strikethrough === true,
    underline: given.underline === true, code: given.code === true, color: colorName(given.color) ?? "default",
  };
  return [{ type: "text", text: { content, ...link }, annotations }];
}

/**
 * The blocks of a chore page's body that a new Chore log row starts with: paragraphs, headings, bulleted and numbered list
 * items and to-dos (always unticked), built afresh from their text so nothing read-only is sent back. Everything else
 * (images, files, embeds, toggles, tables) and every nested block is left out. At most 100 blocks.
 */
export function copyBlocks(blocks: readonly Json[]): Json[] {
  const out: Json[] = [];
  let bytes = 2;
  for (const block of blocks) {
    if (out.length >= maxBlocks) break;
    const type = block?.type;
    if (typeof type !== "string" || !copyable.has(type) || block?.in_trash || block?.archived) continue;
    const value = block[type];
    if (!value || !Array.isArray(value.rich_text)) continue;
    const color = colorName(value.color);
    const copy = { object: "block", type, [type]: {
      rich_text: (value.rich_text as Json[]).slice(0, 100).flatMap(textPart),
      ...(color ? { color } : {}),
      ...(type === "to_do" ? { checked: false } : {}),
    } };
    // Well under Notion's request size, with the row's properties: the blocks that don't fit are left off the end.
    bytes += new TextEncoder().encode(JSON.stringify(copy)).byteLength + 1;
    if (bytes > maxBodyBytes) break;
    out.push(copy);
  }
  return out;
}

/** A property of a page by its mapped ID, compared decoded. */
export const pageProperty = (page: Json, mapping: PropertyMapping): Json | undefined =>
  (Object.values(page?.properties ?? {}) as Json[]).find((item) => decodedId(item?.id) === decodedId(mapping.id));

export const plainText = (value: unknown): string => Array.isArray(value) ? value.map((part: Json) => String(part?.plain_text ?? part?.text?.content ?? "")).join("") : "";

/** Person IDs in a people property, bots left out. */
export const peopleIds = (property: Json | undefined): string[] =>
  ((property?.people ?? []) as Json[]).filter((user) => user?.id && user.type !== "bot").map((user) => canonicalId(user.id) ?? String(user.id));
