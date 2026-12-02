import test from "node:test";
import assert from "node:assert/strict";
import { parseInput, gasFullNames, mergeNames, slashDate, carryOver } from "./full-today.mjs";

test("Mac から渡る本日満了の印を読む", () => {
  assert.deepEqual(parseInput("2026-12-02|さら,みか"), { date: "2026-12-02", names: ["さら", "みか"] });
  assert.deepEqual(parseInput("2026-12-02|"), { date: "2026-12-02", names: [] });
  assert.equal(parseInput(""), null);
  assert.equal(parseInput("さら"), null);
});

test("予約管理の ○✖ で満了の人を読む（形が違えば足さない）", () => {
  assert.deepEqual(gasFullNames({ ok: true, busy: [], full: ["みお", "", 3] }), ["みお"]);
  assert.deepEqual(gasFullNames({ ok: true, busy: [] }), []); // 古い予約管理（full なし）
  assert.deepEqual(gasFullNames({ ok: false, full: ["みお"] }), []);
  assert.deepEqual(mergeNames(["さら"], ["みお", "さら"]), ["さら", "みお"]);
  assert.equal(slashDate("2026-12-02"), "2026/12/2");
});

test("公開中の印から引き継ぐのは Mac の手動の印だけ（○✖の満了は毎回読み直す）", () => {
  assert.deepEqual(carryOver({ date: "2026-12-02", names: ["さら", "みお"], manual: ["さら"] }), { date: "2026-12-02", names: ["さら"] });
  assert.deepEqual(carryOver({ date: "2026-12-02", names: ["さら"] }), { date: "2026-12-02", names: ["さら"] }); // 古い形
  assert.equal(carryOver(null), null);
  assert.equal(carryOver({ names: [] }), null);
});
