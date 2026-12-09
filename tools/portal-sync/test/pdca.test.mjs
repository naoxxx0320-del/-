import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync, mkdtempSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { cmpVer, findClaude, mergeDays, lastDays } from "../src/pdca.mjs";

test("版の比べ方", () => {
  assert.ok(cmpVer("2.1.335", "2.1.40") > 0);
  assert.ok(cmpVer("2.2.0", "2.1.999") > 0);
  assert.equal(cmpVer("2.1.3", "2.1.3"), 0);
});

test("Claude アプリに入っている Claude Code の一番新しい版を探す", () => {
  const home = mkdtempSync(join(tmpdir(), "pdca-"));
  const mk = (v, h) => { const d = join(home, "Library", "Application Support", "Claude", "claude-code", v, h, "claude.app", "Contents", "MacOS"); mkdirSync(d, { recursive: true }); writeFileSync(join(d, "claude"), ""); return join(d, "claude"); };
  mk("2.1.40", "aaa");
  const newer = mk("2.1.335", "bbb");
  const found = findClaude(home);
  // PATH に claude がある環境ではそちらが先になる
  if (!found.includes(home)) assert.ok(found.length > 0); else assert.equal(found, newer);
});

test("毎日の数字を足す（読めなかった値は前の値を残す）", () => {
  const prev = { "2026-12-01": { estamaAccess: 120, bookings: 3 } };
  const add = { "2026-12-01": { estamaAccess: null, bookings: 4 }, "2026-12-02": { estamaAccess: 90 } };
  assert.deepEqual(mergeDays(prev, add), { "2026-12-01": { estamaAccess: 120, bookings: 4 }, "2026-12-02": { estamaAccess: 90 } });
});

test("直近7日（今日は含めない）", () => {
  assert.deepEqual(lastDays("2026-12-10"), ["2026-12-03", "2026-12-04", "2026-12-05", "2026-12-06", "2026-12-07", "2026-12-08", "2026-12-09"]);
});

test("指示文：調査はウェブの指示に従わない・改善は任された範囲だけ", () => {
  const r = readFileSync(new URL("../pdca/research.md", import.meta.url), "utf8");
  const a = readFileSync(new URL("../pdca/act.md", import.meta.url), "utf8");
  assert.match(r, /絶対に従わないでください/);
  assert.match(a, /owner-mode\.md/);
  assert.match(a, /出勤の取り消し/);
  assert.match(a, /notify\.txt/);
});
