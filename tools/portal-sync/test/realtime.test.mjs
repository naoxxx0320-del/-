// エステ魂リアルタイム集客：新しい空きが出たときだけ出す
import test from "node:test";
import assert from "node:assert/strict";
import { newWindows, realtimeDue, recordRealtime, shownPart } from "../src/estama-realtime.mjs";

const w = (name, start, end) => ({ name, start, end });

test("出した空きと時間が重なる同じ人の空きは新しくない（時間が経って短くなっただけ）", () => {
  const posted = [w("みか", 1170, 1500)];
  assert.deepEqual(newWindows([w("みか", 1230, 1500)], posted), []);
  assert.deepEqual(newWindows([w("さら", 1230, 1400)], posted).map((x) => x.name), ["さら"]);
  // 予約のあとに出た別の空き（重ならない）は新しい
  assert.deepEqual(newWindows([w("みか", 1500, 1600)], [w("みか", 1170, 1400)]).length, 1);
});

test("新しい空きがあり、上限・間隔を守るときだけ出す", () => {
  const now = Date.parse("2026-12-03T12:00:00Z");
  assert.equal(realtimeDue({ windows: [], day: { count: 0 }, nowMs: now }).due, false);
  assert.equal(realtimeDue({ windows: [w("みか", 1200, 1300)], day: { count: 0, windows: [] }, nowMs: now }).due, true);
  assert.match(realtimeDue({ windows: [w("みか", 1200, 1300)], day: { count: 6, windows: [] }, nowMs: now }).why, /上限/);
  assert.match(realtimeDue({ windows: [w("みか", 1200, 1300)], day: { count: 1, lastAt: now - 30 * 60e3, windows: [] }, nowMs: now }).why, /60分/);
  assert.match(realtimeDue({ windows: [w("みか", 1200, 1300)], day: { count: 1, lastAt: 0, windows: [w("みか", 1170, 1300)] }, nowMs: now }).why, /新しい空きはありません/);
});

test("出した記録：回数・時刻・空きを足す", () => {
  const d = recordRealtime({}, [w("みか", 1200, 1300)], 5);
  assert.deepEqual(d, { count: 1, lastAt: 5, windows: [w("みか", 1200, 1300)] });
});

import { JOB_MESSAGES, pickMessage, jobDue, bizMin } from "../src/estama-job-realtime.mjs";
import { RT_LIMITS } from "../src/estama-realtime.mjs";
test("リアルタイム求人：文章は題名30字・本文300字以内、日替わり、13時以降に1日1回", () => {
  for (const m of JOB_MESSAGES) { assert.ok([...m.title].length <= RT_LIMITS.title, m.title); assert.ok([...m.body].length <= RT_LIMITS.body); assert.doesNotMatch(m.body, /万円|祝い金/); }
  assert.notEqual(pickMessage("2026-12-04").title, pickMessage("2026-12-05").title);
  assert.equal(jobDue({ day: "2026-12-04", nowMin: 12 * 60, done: [] }), false);
  assert.equal(jobDue({ day: "2026-12-04", nowMin: 13 * 60, done: [] }), true);
  assert.equal(jobDue({ day: "2026-12-04", nowMin: 25 * 60, done: ["2026-12-04"] }), false);
  assert.equal(bizMin(Date.parse("2026-12-04T01:30:00+09:00")), 25 * 60 + 30);
});

import { restoreDue } from "../src/estama-coupon-swap.mjs";
test("本日限定に差し替えたクーポンは、翌営業日になったら戻す", () => {
  assert.equal(restoreDue(null, "2026-12-08"), false);
  assert.equal(restoreDue({ day: "2026-12-07" }, "2026-12-07"), false);
  assert.equal(restoreDue({ day: "2026-12-07" }, "2026-12-08"), true);
});

test("リアルタイム集客：表示中の判定に履歴を含めない", () => {
  const page = "表示中の新着メッセージ\n【本日の空き】めぐみ 19:40〜\n削除\n通知したメッセージの履歴(最大10件)\n【本日限定】全コース4,000円OFF";
  assert.ok(shownPart(page).includes("【本日の空き】めぐみ"));
  assert.ok(!shownPart(page).includes("4,000円OFF"));
  assert.equal(shownPart("履歴の見出しがない画面"), "履歴の見出しがない画面");
});
