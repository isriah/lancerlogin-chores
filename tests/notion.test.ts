// Layout checks, the write allow-lists and the Core client wrapper. Synthetic data only.
import "./helpers/sdk-hooks.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { AppError, ChoresNotion, assertWritable, logWritable, notionFailure, statusValue, type Schema } from "../src/notion.ts";
import { CoreHttpError, CoreNotionError, createCoreNotion, type Cost, type CoreNotion } from "./helpers/core-notion-stub.ts";
import { ids, stubNotion, type Stub } from "./helpers/notion-stub.ts";

/** Both databases bound in Core, and a client for one invocation. */
function bound(core: CoreNotion = createCoreNotion()) {
  core.connect();
  core.bind("chores", { databaseId: ids.choresDatabase, dataSourceId: ids.choresSource, name: "Test Chores" });
  core.bind("log", { databaseId: ids.logDatabase, dataSourceId: ids.logSource, name: "Test Chore log" });
  const cost: Cost = { d1: 0, external: 0, notion: 0 };
  return { core, cost, client: new ChoresNotion(core.service(cost) as any) };
}
async function withNotion<T>(work: (notion: Stub) => Promise<T>): Promise<T> {
  const notion = stubNotion();
  try { return await work(notion); } finally { notion.restore(); }
}
const schema = () => withNotion(() => bound().client.readSchema());

test("the layout comes from Core's column matches: two requests, and extra columns such as the Board column formula are ignored", () => withNotion(async (notion) => {
  const { client, cost } = bound();
  const read = await client.readSchema();
  assert.equal(cost.notion, 2);
  assert.deepEqual(Object.keys(read.log.properties).sort(), ["assignedBy", "chore", "date", "done", "name", "person", "status"]);
  assert.equal(read.chores.properties.days.type, "multi_select");
  assert.equal(read.log.name, "Test Chore log");
  assert.ok(notion.sources.get(ids.logSource).properties["Board column"], "the fixture has the extra formula");
}));

test("columns and Status options an Admin matched under other names are used by their Notion IDs", () => withNotion(async (notion) => {
  const log = notion.sources.get(ids.logSource);
  log.properties.Assignee = log.properties.Person; delete log.properties.Person;
  const status = log.properties.Status.select.options as { id: string; name: string }[];
  const assigned = status.find((option) => option.name === "Assigned")!; assigned.name = "Picked";
  const { core, client } = bound();
  core.state.matches.set("log", {
    name: { propertyId: "title" }, date: { propertyId: "date" }, chore: { propertyId: "chor" }, person: { propertyId: "pe%3Ars" }, done: { propertyId: "done" }, assignedBy: { propertyId: "asby" },
    status: { propertyId: "stat", options: Object.fromEntries([["assigned", "Picked"], ["replacement", "Replacement"], ["reassigned", "Reassigned (not checked in)"]].map(([id, name]) => [id, { id: status.find((option) => option.name === name)!.id, name }])) },
  });
  const read = await client.readSchema();
  assert.equal(read.log.properties.person.id, "pe%3Ars");
  assert.deepEqual(statusValue(read, "Assigned"), { select: { id: assigned.id } }, "Chores' Assigned is the option now called Picked");
}));

test("a problem Core reports stops the read and names the binding: a retyped column, a missing Status option, a relation elsewhere", async () => {
  const refused = async (change: (notion: Stub) => void, field: string, pattern: RegExp) => withNotion(async (notion) => {
    change(notion);
    await assert.rejects(bound().client.readSchema(), (error: AppError & { field?: string }) => error.code === "schema" && error.field === field && pattern.test(error.message));
  });
  await refused((notion) => { notion.sources.get(ids.choresSource).properties["People needed"] = { id: "pndd", type: "rich_text", rich_text: {} }; }, "chores", /Chores database: People needed/);
  await refused((notion) => { notion.sources.get(ids.logSource).properties.Status.select.options.pop(); }, "log", /Chore log: Status: option_unmatched \(reassigned\)/);
  await refused((notion) => { notion.sources.get(ids.logSource).properties.Chore.relation.data_source_id = ids.otherSource; }, "log", /Chore: relation/);
  await withNotion(async () => {
    const { core, client } = bound(); core.state.bindings.delete("log");
    await assert.rejects(client.readSchema(), (error: AppError & { field?: string }) => error.code === "notion_unbound" && error.field === "log");
  });
});

test("Chore log writes are limited to the listed properties: Done is read only, and the Board column formula is never written", async () => {
  const s: Schema = await schema();
  assert.ok(!(logWritable as readonly string[]).includes("done"));
  assertWritable(s, { title: {}, date: {}, chor: {}, "pe%3Ars": {}, stat: {}, asby: {} });
  assertWritable(s, { "pe:rs": {} });
  assert.throws(() => assertWritable(s, { done: { checkbox: true } }), (error: AppError) => error.code === "write_not_allowed");
  assert.throws(() => assertWritable(s, { brdc: { formula: {} } }), (error: AppError) => error.code === "write_not_allowed");
  assert.throws(() => assertWritable(s, {}), (error: AppError) => error.code === "write_not_allowed");
});

test("a write outside the allow-list is refused before anything reaches Core or Notion", async () => {
  const notion = stubNotion();
  try {
    const { client, cost } = bound();
    const s = await client.readSchema(); const before = notion.calls.length; cost.notion = 0;
    await assert.rejects(client.createLogRow(s, { done: { checkbox: true } }), (error: AppError) => error.code === "write_not_allowed");
    assert.equal(notion.calls.length, before);
    assert.equal(cost.notion, 0);
  } finally { notion.restore(); }
});

test("Core's failures become plugin codes with fixed messages; a paused delivery is its own code", () => {
  const service = createCoreNotion().service({ d1: 0, external: 0, notion: 0 }) as any;
  const rateLimited = notionFailure(service, new CoreNotionError("Notion said something private", "notion_429", { providerStatus: 429, retryAfterMs: 2500 }))!;
  assert.equal(rateLimited.code, "notion_429");
  assert.deepEqual(rateLimited.details, { retryAfterMs: 2500 });
  assert.doesNotMatch(rateLimited.message, /private/);
  assert.equal(notionFailure(service, new CoreNotionError("x", "notion_paused", { providerStatus: 429, retryAfterMs: 10 }))!.code, "notion_429");
  assert.equal(notionFailure(service, new CoreNotionError("x", "notion_unbound", { status: 409 }))!.code, "notion_unbound");
  const uncertain = notionFailure(service, new CoreNotionError("x", "notion_network", { uncertain: true }))!;
  assert.equal(uncertain.code, "notion_network");
  assert.equal(uncertain.uncertain, true);
  assert.equal(notionFailure(service, new CoreHttpError(409, "Outbound delivery is paused"))?.code, "delivery_paused");
  assert.equal(notionFailure(service, new Error("unrelated")), undefined);
});

test("on upgrade, a column renamed since Chores last verified stays matched through the IDs Chores recorded", () => withNotion(async (notion) => {
  const before = await bound().client.readSchema();
  const log = notion.sources.get(ids.logSource);
  log.properties.Assignee = log.properties.Person; delete log.properties.Person;
  await assert.rejects(bound().client.readSchema(), (error: AppError) => error.code === "schema", "by exact name alone, the renamed column is unmatched");
  const read = await bound().client.readSchema(before);
  assert.equal(read.log.properties.person.id, "pe%3Ars");
  // Another database's recorded IDs are never offered.
  const moved = { ...before, log: { ...before.log, dataSourceId: ids.otherSource } };
  await assert.rejects(bound().client.readSchema(moved), (error: AppError) => error.code === "schema");
}));
