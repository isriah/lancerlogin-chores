// The Discord post's chore links: any Notion host links, anything else is plain text. All data is synthetic.
import "./helpers/sdk-hooks.ts";
import test from "node:test";
import assert from "node:assert/strict";
const { assignmentPost } = await import("../src/discord.ts");

const line = (url: string | null) => assignmentPost("2026-11-30", [{ choreName: "Test Chore", url, people: [{ name: "Test Student A", discordUserId: null }], unfilled: 0 }]).content.split("\n")[1];

test("chore names link to their Notion page on any Notion host, including app.notion.com", () => {
  assert.equal(line("https://app.notion.com/p/42454cec72fc8148bb4cefd99c70f981"), "• [Test Chore](<https://app.notion.com/p/42454cec72fc8148bb4cefd99c70f981>) – Test Student A");
  assert.equal(line("https://www.notion.so/abc"), "• [Test Chore](<https://www.notion.so/abc>) – Test Student A");
  assert.equal(line("https://team.notion.site/abc"), "• [Test Chore](<https://team.notion.site/abc>) – Test Student A");
});

test("a link to anywhere else, or none, leaves the chore name as text", () => {
  assert.equal(line("https://example.test/notion.so/abc"), "• Test Chore – Test Student A");
  assert.equal(line("https://notion.so.example.test/abc"), "• Test Chore – Test Student A");
  assert.equal(line("http://www.notion.so/abc"), "• Test Chore – Test Student A");
  assert.equal(line(null), "• Test Chore – Test Student A");
});
