// Calls the plugin's routes and job the way Core does, adapted from Part Requests' harness. The database reproduces Core's
// scoped database as far as cost goes: reads started in one tick share one batch, and every batch or lone statement counts
// as one D1 query. Every member is synthetic ("Test Student A", @example.test).
import "./sdk-hooks.ts";
import { createTestDatabase, type TestDatabase } from "./d1.ts";
import { createCoreNotion, type Cost } from "./core-notion-stub.ts";
import { ids } from "./notion-stub.ts";
import type { Database, Statement } from "../../src/http.ts";

export const dashboard = "https://site.example.test";

export class StatusError extends Error {
  readonly status: number;
  constructor(status: number, message: string) { super(message); this.status = status; }
}

/**
 * Core's read coalescing and query counting. `fail`, when set, is asked about each statement before it runs; returning true
 * makes that statement (or its whole batch) throw as a D1 failure would.
 */
export function coreDatabase(test: TestDatabase) {
  const state = { queries: 0, fail: undefined as ((sql: string) => boolean) | undefined };
  const sqlOf = new WeakMap<object, string>();
  const check = (sql: string) => { if (state.fail?.(sql)) throw new Error("D1_ERROR: simulated"); };
  const originals = new WeakMap<object, any>();
  let queue: { statement: any; resolve: (result: any) => void; reject: (error: unknown) => void }[] | undefined;
  const flush = (items: NonNullable<typeof queue>) => {
    state.queries++;
    for (const item of items) { try { item.resolve(item.statement.execute()); } catch (error) { item.reject(error); } }
  };
  const read = (statement: any) => new Promise<any>((resolve, reject) => {
    if (!queue) { const items: NonNullable<typeof queue> = queue = []; queueMicrotask(() => { queue = undefined; flush(items); }); }
    queue.push({ statement, resolve, reject });
  });
  function wrap(original: any, sql: string): Statement {
    const reads = /^\s*(SELECT|WITH)\b/i.test(sql);
    const statement: Statement = {
      bind: (...values: unknown[]) => wrap(original.bind(...values), sql),
      async first<T>() { check(sql); if (reads) return ((await read(original)).results[0] as T) ?? null; state.queries++; return await original.first() as T; },
      async all<T>() { check(sql); if (reads) return await read(original) as { results?: T[] }; state.queries++; return await original.all(); },
      async run() { check(sql); state.queries++; return original.run(); },
    };
    originals.set(statement, original);
    sqlOf.set(statement, sql);
    return statement;
  }
  const db: Database = {
    prepare: (sql: string) => wrap(test.prepare(sql), sql),
    async batch(statements: Statement[]) { state.queries++; for (const statement of statements) check(sqlOf.get(statement)!); return test.batch(statements.map((statement) => originals.get(statement))); },
  };
  return { db, state };
}

export type Harness = ReturnType<typeof createHarness>;

/** One scheduler slice's spend: the plugin's D1 queries plus Core's Notion bookkeeping, and the Notion requests. */
export type SliceCost = { readonly d1: number; readonly external: number; readonly notion: number; readonly total: number };

export function createHarness(api: any) {
  const test = createTestDatabase();
  test.run("INSERT INTO members(id,installation_id,external_id,first_name,last_name,email) VALUES ('m-a','primary','9001','Test Student','A','student.a@example.test')");
  test.run("INSERT INTO members(id,installation_id,external_id,first_name,last_name,email) VALUES ('m-b','primary','9002','Test Student','B','student.b@example.test')");
  const { db, state } = coreDatabase(test);
  const core = createCoreNotion();
  let lastCost: Cost = { d1: 0, external: 0, notion: 0 };
  const discord = createDiscord();
  /** `services` for one invocation, as Core builds them per request and per job run. */
  function services() { lastCost = { d1: 0, external: 0, notion: 0 }; return { notion: core.service(lastCost), discord: discord.service }; }
  /** One run of the chores.run job, as the scheduler calls it with steps. */
  const job = () => api.jobs["chores.run"]({ db, services: services(), scheduler: { steps: true } });
  /** Run the job until it has nothing left, at most `limit` slices. Returns how many slices worked. */
  async function drain(limit = 60) {
    for (let index = 0; index < limit; index++) if (!(await job())?.more) return index;
    throw new Error("the job never ran out of work");
  }

  async function call(method: string, path: string, init: { body?: unknown; role?: "admin" | "operator" | null; origin?: string } = {}) {
    const url = new URL(`https://worker.example.test${path}`);
    const family = ["/admin/chores", "/module-setup/chores"].find((prefix) => url.pathname.startsWith(prefix))!;
    const request = new Request(url, { method, headers: init.origin ? { origin: init.origin } : {} });
    const role = init.role === undefined ? "admin" : init.role;
    const context = {
      request, url, db, services: services(), dashboardOrigin: dashboard,
      json: async () => init.body,
      async requireRole(roles: readonly string[]) {
        if (!role) throw new StatusError(401, "Sign in");
        if (!roles.includes(role)) throw new StatusError(403, "Your role cannot perform this action");
        return { userId: "u-admin", role };
      },
      requireDashboardOrigin(message: string) { if (init.origin !== dashboard) throw new StatusError(403, message); },
    };
    let result: Response | undefined;
    try { result = await api.routes[family](context); }
    catch (error) { if (error instanceof StatusError) result = Response.json({ error: error.message }, { status: error.status }); else throw error; }
    if (!result) return { status: 404, body: undefined as any, text: "" };
    const text = await result.text();
    return { status: result.status, body: text ? JSON.parse(text) : undefined, text };
  }

  const setup = (method: string, path: string, body?: unknown) => call(method, `/module-setup/chores${path}`, { body, origin: dashboard });
  const admin = (method: string, path: string, body?: unknown, role: "admin" | "operator" = "admin") => call(method, `/admin/chores${path}`, { body, origin: dashboard, role });

  /** Core's connection with both bindings, as an Admin leaves them. */
  function bindAll() {
    core.connect();
    core.bind("chores", { databaseId: ids.choresDatabase, dataSourceId: ids.choresSource, name: "Test Chores" });
    core.bind("log", { databaseId: ids.logDatabase, dataSourceId: ids.logSource, name: "Test Chore log" });
  }

  /** Bind, then the real verify route. */
  async function connect() {
    bindAll();
    const verified = await setup("POST", "/verify", {});
    if (verified.status !== 200) throw new Error(`verify ${verified.text}`);
  }

  /** Chores switched on, with dry-run as given. */
  function settings(values: { enabled?: boolean }) {
    test.run("INSERT OR IGNORE INTO chores_settings(installation_id,dry_run,updated_ms) VALUES ('primary',0,0)");
    if (values.enabled !== undefined) test.run("UPDATE chores_settings SET enabled=? WHERE installation_id='primary'", values.enabled ? 1 : 0);
  }

  return { test, db, state, core, discord, services, call, setup, admin, bindAll, connect, settings, job, drain };
}

export const guildId = "900000000000000001";
export class DiscordError extends Error {
  readonly status: number | undefined; readonly retryAfterMs: number | undefined;
  constructor(status?: number, retryAfterMs?: number) { super(`Discord ${status ?? "unclear"}`); this.status = status; this.retryAfterMs = retryAfterMs; }
}

/**
 * Core's Discord connection for one test server: channels, the messages sent, and `fail` to make the next matching request
 * throw. Channel IDs are synthetic.
 */
export function createDiscord() {
  const state = {
    ready: true, nextId: 1,
    channels: [
      { id: "910000000000000001", name: "chores", type: 0, parent_id: "910000000000000009", position: 1, guild_id: guildId },
      { id: "910000000000000002", name: "general", type: 0, parent_id: null, position: 0, guild_id: guildId },
      { id: "910000000000000003", name: "voice", type: 2, parent_id: null, position: 2, guild_id: guildId },
      { id: "910000000000000009", name: "Build season", type: 4, parent_id: null, position: 0, guild_id: guildId },
    ] as any[],
    hidden: new Set<string>(),
    sent: [] as { channelId: string; body: any; id: string }[],
    /** Edits of sent messages, in order, and the messages deleted in Discord (an edit of one is refused with 404). */
    edits: [] as { channelId: string; messageId: string; body: any }[],
    deleted: new Set<string>(),
    requests: [] as string[],
    fail: undefined as ((method: string, path: string) => DiscordError | undefined) | undefined,
  };
  const service = {
    async ready() { return state.ready; },
    async client() {
      return {
        guildId,
        async request(path: string, init: RequestInit) {
          const method = init.method ?? "GET"; state.requests.push(`${method} ${path}`);
          const failure = state.fail?.(method, path); if (failure) throw failure;
          let match: RegExpMatchArray | null;
          if (method === "GET" && path === `/guilds/${guildId}/channels`) return { body: state.channels };
          if (method === "GET" && (match = path.match(/^\/channels\/(\d+)$/))) {
            const channel = state.channels.find((item) => item.id === match![1]);
            if (!channel || state.hidden.has(channel.id)) throw new DiscordError(404);
            return { body: channel };
          }
          if (method === "POST" && (match = path.match(/^\/channels\/(\d+)\/messages$/))) {
            const id = String(920000000000000000n + BigInt(state.nextId++));
            state.sent.push({ channelId: match[1]!, body: JSON.parse(String(init.body)), id });
            return { body: { id } };
          }
          if (method === "PATCH" && (match = path.match(/^\/channels\/(\d+)\/messages\/(\d+)$/))) {
            const message = state.sent.find((item) => item.id === match![2] && item.channelId === match![1]);
            if (!message || state.deleted.has(message.id)) throw new DiscordError(404);
            const body = JSON.parse(String(init.body));
            state.edits.push({ channelId: match[1]!, messageId: match[2]!, body });
            return { body: { id: message.id, content: body.content } };
          }
          throw new DiscordError(404);
        },
      };
    },
    providerStatus: (error: unknown) => error instanceof DiscordError ? error.status : undefined,
    retryAfterMs: (error: unknown) => error instanceof DiscordError ? error.retryAfterMs : undefined,
  };
  return { state, service };
}
