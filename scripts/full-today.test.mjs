import test from "node:test";
import assert from "node:assert/strict";
import { parseInput } from "./full-today.mjs";

test("Mac から渡る本日満了の印を読む", () => {
  assert.deepEqual(parseInput("2026-12-02|さら,みか"), { date: "2026-12-02", names: ["さら", "みか"] });
  assert.deepEqual(parseInput("2026-12-02|"), { date: "2026-12-02", names: [] });
  assert.equal(parseInput(""), null);
  assert.equal(parseInput("さら"), null);
});
