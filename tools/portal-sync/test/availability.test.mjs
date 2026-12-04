// 空き判定の共通部分：準備時間・今すぐ始められる空き・ご案内状況の判定・一時停止（通信しない）
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { freeWindows, startableWindows, nextWindow, prepOf } from "../src/news/vacancy.mjs";
import { nowJudge } from "../src/now-status.mjs";
import { workingState, shopButton, STATUS } from "../src/estama-gonow.mjs";
import { marks, blockedNames } from "../src/full-today.mjs";
import { parsePower } from "../src/status.mjs";
import { isRetired } from "../src/retired.mjs";

const M = Date.parse("2026-12-02T00:00:00+09:00");
const at = (h, m = 0) => M + (h * 60 + m) * 60000;
const mika = { key: "みか", name: "みか", start: 19 * 60 + 30, end: 25 * 60 };

test("今すぐ始められる空き：告知用の「30分より後」の決まりを使わない", () => {
  const nowMs = at(20, 2);
  assert.equal(freeWindows({ shifts: [mika], busy: [], midnightMs: M, nowMs })[0].start, 20 * 60 + 40); // 告知用は30分後から
  const s = startableWindows({ shifts: [mika], busy: [], midnightMs: M, nowMs });
  assert.equal(s.length, 1);
  assert.equal(s[0].start, 20 * 60 + 10); // 今（10分刻み）から
});

test("予約中なら今すぐにはならない／終わってから", () => {
  const busy = [{ th: "みか", s: at(19, 30), e: at(21, 0) }];
  assert.equal(startableWindows({ shifts: [mika], busy, midnightMs: M, nowMs: at(20, 0) }).length, 0);
  assert.equal(nextWindow({ shift: mika, busy, midnightMs: M, nowMs: at(20, 0) }).start, 21 * 60);
});

test("準備時間を予約の前後に足す", () => {
  const busy = [{ th: "みか", s: at(19, 30), e: at(21, 0) }];
  assert.equal(nextWindow({ shift: mika, busy, midnightMs: M, nowMs: at(20, 0), prepMin: 15 }).start, 21 * 60 + 20); // 21:15→10分刻み
  assert.equal(prepOf({}), 0);
  assert.equal(prepOf({ availability: { prepMin: 15 } }), 15);
});

test("今すぐの欄の判定と理由", () => {
  const busy = [{ th: "みか", s: at(19, 30), e: at(21, 0) }];
  const r = nowJudge({ todays: [mika], busy, midnightMs: M, nowMs: at(20, 7) });
  assert.equal(r[0].ok, false);
  assert.match(r[0].reason, /予約中。次の空きは21:00〜/);
  assert.equal(nowJudge({ todays: [mika], busy: [], midnightMs: M, nowMs: at(20, 7) })[0].ok, true);
  assert.equal(nowJudge({ todays: [mika], busy: [], midnightMs: M, nowMs: at(20, 7), marks: { full: [], paused: ["みか"] } })[0].reason, "一時停止の印");
  assert.equal(nowJudge({ todays: [mika], busy: [], midnightMs: M, nowMs: at(18, 0) }).length, 0); // 出勤前は対象外
});

test("ご案内状況：今すぐ・30分以内・1時間以内・受付中・完売", () => {
  const st = (busy, h, m) => workingState({ shift: mika, busy, midnightMs: M, nowMs: at(h, m) });
  assert.equal(st([], 20, 0), "now");
  assert.equal(st([{ th: "みか", s: at(19, 30), e: at(20, 30) }], 20, 5), "in30");
  assert.equal(st([{ th: "みか", s: at(19, 30), e: at(21, 0) }], 20, 5), "in60");
  assert.equal(st([{ th: "みか", s: at(19, 30), e: at(22, 0) }], 20, 5), "later");
  assert.equal(st([{ th: "みか", s: at(19, 30), e: at(24, 30) }], 20, 5), "full");
  assert.equal(shopButton(["now", "later"]), "1");
  assert.equal(shopButton(["in60", "full"]), "2");
  assert.equal(shopButton(["later", "full", "after"]), null); // 出勤中がいても、すぐ案内できなければ押さない
  assert.equal(STATUS.paused, "8");
});

test("満了と一時停止は別の印・その営業日だけ", () => {
  const f = join(mkdtempSync(join(tmpdir(), "marks-")), "m.json");
  writeFileSync(f, JSON.stringify({ date: "2026-12-02", names: ["さら"], paused: ["みか"] }));
  assert.deepEqual(marks("2026-12-02", f), { full: ["さら"], paused: ["みか"], arrived: {} });
  assert.deepEqual(blockedNames("2026-12-02", f).sort(), ["さら", "みか"].sort());
  assert.deepEqual(marks("2026-12-03", f), { full: [], paused: [], arrived: {} });
  writeFileSync(f, JSON.stringify({ date: "2026-12-02", names: ["さら"] })); // 古い形（一時停止なし）
  assert.deepEqual(marks("2026-12-02", f), { full: ["さら"], paused: [], arrived: {} });
});

test("電源の状態を読む", () => {
  assert.deepEqual(parsePower("Now drawing from 'AC Power'\n -InternalBattery-0 (id=1)\t100%; charged;"), { ac: true, battery: 100 });
  assert.deepEqual(parsePower("Now drawing from 'Battery Power'\n -InternalBattery-0 (id=1)\t13%; discharging;"), { ac: false, battery: 13 });
});

test("退店した人", () => {
  assert.equal(isRetired("ななお"), true);
  assert.equal(isRetired("みか"), false);
});
