import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";

const source = readFileSync(new URL("../src/components/Common/listSorting.ts", import.meta.url), "utf8");
const { outputText } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2020 } });
const { sortCommands, sortedRewardCards, availableRewards, sortPeriodicEvents } = await import(
  "data:text/javascript;base64," + Buffer.from(outputText).toString("base64")
);
const ids = (rows) => rows.map((r) => r.id);

test("command names sort naturally and equal creation times keep their original positions in both directions", () => {
  const commands = Object.freeze([
    { id: "ten", name: "звук10", createdAt: "2026-12-01T10:00:00Z" },
    { id: "new", name: "звук3", createdAt: "2026-12-01T10:00:00.001Z" },
    { id: "two", name: "звук2", createdAt: "2026-12-01T15:00:00+05:00" },
  ]);
  assert.deepEqual(ids(sortCommands(commands, "name")), ["two", "new", "ten"]);
  assert.deepEqual(ids(sortCommands(commands, "newest")), ["new", "ten", "two"]);
  assert.deepEqual(ids(sortCommands(commands, "oldest")), ["ten", "two", "new"]);
  assert.deepEqual(ids(sortCommands(commands, "original")), ["ten", "new", "two"]);
});

test("reaction prices use the current Twitch ID and keep missing prices below known prices in either direction", () => {
  const reactions = Object.freeze([
    { id: "missing", rewardId: "gone", rewardTitle: "Аист", enabled: true },
    { id: "local", rewardId: "copy", originalRewardId: "old", rewardTitle: "Шум10", enabled: true },
    { id: "off", rewardId: "quiet", rewardTitle: "Шум2", enabled: false },
    { id: "cheap", rewardId: "small", rewardTitle: "Яблоко", enabled: true },
  ]);
  const prices = new Map([["copy", { cost: 100 }], ["old", { cost: 1 }], ["small", { cost: 2 }], ["quiet", { cost: 100 }]]);
  const rows = (order, catalog = prices) => ids(sortedRewardCards(reactions, catalog, order));
  assert.deepEqual(rows("cheapest"), ["cheap", "off", "local", "missing"]);
  assert.deepEqual(rows("priciest"), ["off", "local", "cheap", "missing"]);
  assert.deepEqual(rows("name"), ["missing", "off", "local", "cheap"]);
  assert.deepEqual(rows("cheapest", new Map()), rows("name"));
  assert.deepEqual(rows("original"), ["missing", "local", "off", "cheap"]);
});

test("the picker includes unconfigured text rewards and breaks price and title ties by ID", () => {
  const channel = Object.freeze([
    { id: "b", title: "Звук", cost: 10 }, { id: "used", title: "Другая", cost: 1 },
    { id: "text", title: "Вопрос", cost: 2, requiresInput: true }, { id: "a", title: "Звук", cost: 10 },
  ]);
  assert.deepEqual(ids(availableRewards(channel, [{ id: "local", rewardId: "used" }])), ["text", "a", "b"]);
});

test("periodic cards compare numeric intervals and names without moving timeline tracks", () => {
  const events = Object.freeze([
    { id: "slow", name: "Анонс", intervalSec: 7200 },
    { id: "ten", name: "Таймер10", intervalSec: 30, offsetSec: 0 },
    { id: "two", name: "Таймер2", intervalSec: 30, offsetSec: 20 },
  ]);
  assert.deepEqual(ids(sortPeriodicEvents(events, "frequent")), ["two", "ten", "slow"]);
  assert.deepEqual(ids(sortPeriodicEvents(events, "infrequent")), ["slow", "two", "ten"]);
  assert.deepEqual(ids(sortPeriodicEvents(events, "name")), ["slow", "two", "ten"]);
  assert.deepEqual(ids(sortPeriodicEvents(events, "original")), ["slow", "ten", "two"]);
});
