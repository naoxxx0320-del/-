/* ○✖（30分ごとの空き管理）のテスト。模擬シートの上で実際の lib.gs / Code.gs を動かす。
 *   実行: node apps-script/booking/tests/slots.test.mjs */
import assert from "node:assert/strict";
import { makeSheet, load, plain } from "./harness.mjs";

const HEAD = ["日付", "ラベル", "名前", "出勤時間", "ステータス", "出勤", "区分", "エリア"];
const sched = () => makeSheet("出勤情報", [
  HEAD,
  ["2026/10/7", "10/7(水)", "みお", "19:00〜23:00", "空きあり", "○", "確定", "亀戸"],
  ["2026/10/7", "10/7(水)", "さら", "20:00〜翌1:00", "空きあり", "○", "確定", "亀戸"],
]);

let passed = 0;
const t = (name, fn) => { fn(); passed++; console.log("  ✓ " + name); };
console.log("○✖（空き管理） テスト");

t("shiftSlots: 出勤を30分の枠に区切る（:00・:30にそろえる）", () => {
  const g = load({});
  assert.deepEqual(plain(g.shiftSlots(1140, 1260, 30)), [1140, 1170, 1200, 1230]);
  assert.deepEqual(plain(g.shiftSlots(1150, 1200, 30)), [1140, 1170]);
  assert.deepEqual(plain(g.shiftSlots(null, 1200, 30)), []);
});

t("slotStates: 予約は bk、前後20分の準備は prep、手動は x、残りは o。過ぎた枠は past", () => {
  const g = load({});
  // 19:00〜23:00、予約 20:00〜21:00、手動✖ 22:30
  const st = plain(g.slotStates({ startMin: 1140, endMin: 1380, step: 30, busy: [{ s: 1200, e: 1260 }], prepMin: 20, blocked: [1350], nowMin: 1175 }));
  const map = Object.fromEntries(st.map((x) => [x.min, x.st]));
  assert.deepEqual(map, { 1140: "o", 1170: "prep", 1200: "bk", 1230: "bk", 1260: "prep", 1290: "o", 1320: "o", 1350: "x" });
  assert.equal(st[0].past, true); // 19:00〜19:30 は 19:35 には終わっている
  assert.equal(st[1].past, false); // 19:30〜20:00 は途中
});

t("isFullSlots: 残りの枠がすべて✖なら満了。過ぎた○は数えない。全部過ぎたら満了ではない", () => {
  const g = load({});
  const s = (st, past = false) => ({ st, past });
  assert.equal(g.isFullSlots([s("o", true), s("bk"), s("x"), s("prep")]), true);
  assert.equal(g.isFullSlots([s("bk"), s("o")]), false);
  assert.equal(g.isFullSlots([s("x", true), s("x", true)]), false);
  assert.equal(g.isFullSlots([]), false);
});

t("blockRanges: 続いている枠をつなぐ（重複・順不同も可）", () => {
  const g = load({});
  assert.deepEqual(plain(g.blockRanges([1260, 1200, 1230, 1230, 1350], 30)), [{ s: 1200, e: 1290 }, { s: 1350, e: 1380 }]);
});

function setup(nowLabel = "18:00") {
  const props = {};
  const g = load({ 出勤情報: sched() }, props);
  g.nowMs_ = () => g.parseJstDateTime("2026/10/7", nowLabel);
  g.bizTodayStr_ = () => "2026/10/7";
  g.adminTherapists = () => ({ ok: true, therapists: [{ id: "みお", name: "みお" }, { id: "さら", name: "さら" }] });
  g.visitInfoMap_ = () => ({});
  g.appendRow_ = () => {};
  g.notifyCustomer_ = () => {};
  g.genId_ = (p) => p + Math.random();
  g.Utilities.formatDate = () => "2026/10/07 00:00:00";
  const deploys = [];
  g.autoDeploy_ = () => { deploys.push(1); return { deployed: true, note: "" }; };
  return { g, props, deploys };
}

t("adminSlotSet: 手動の✖をプロパティに保存（台帳は変えない）・○に戻すと消える・履歴に残す", () => {
  const { g, props } = setup();
  let r = g.adminSlotSet({ date: "2026/10/7", therapistId: "みお", mins: [1200, 1230], blocked: true });
  assert.equal(r.ok, true);
  assert.deepEqual(JSON.parse(props.SLOTX_20261007), { みお: [1200, 1230] });
  const mio = r.therapists.find((x) => x.id === "みお");
  assert.equal(mio.slots.find((x) => x.min === 1200).st, "x");
  assert.equal(mio.full, false);
  r = g.adminSlotSet({ date: "2026/10/7", therapistId: "みお", mins: [1200, 1230], blocked: false });
  assert.equal(props.SLOTX_20261007, undefined);
  assert.equal(g.__history.length, 2);
  assert.equal(g.__history[0][2], "SLOT");
  // 不正な枠（30分の倍数でない）・日付なしは断る
  assert.equal(g.adminSlotSet({ date: "2026/10/7", therapistId: "みお", mins: [1201], blocked: true }).ok, false);
  assert.equal(g.adminSlotSet({ date: "", therapistId: "みお", mins: [1200], blocked: true }).ok, false);
});

t("adminSlotSet: 残りが全部✖になると満了。今日の満了が変わったときだけサイトを作り直す", () => {
  const { g, deploys } = setup();
  const all = [1140, 1170, 1200, 1230, 1260, 1290, 1320, 1350];
  let r = g.adminSlotSet({ date: "2026/10/7", therapistId: "みお", mins: all.slice(0, 7), blocked: true, wasFull: false });
  assert.equal(r.therapists.find((x) => x.id === "みお").full, false);
  assert.equal(deploys.length, 0);
  r = g.adminSlotSet({ date: "2026/10/7", therapistId: "みお", mins: [1350], blocked: true, wasFull: false });
  assert.equal(r.therapists.find((x) => x.id === "みお").full, true);
  assert.equal(deploys.length, 1);
  assert.match(r.deployNote, /満了/);
  r = g.adminSlotSet({ date: "2026/10/7", therapistId: "みお", mins: [1350], blocked: false, wasFull: true });
  assert.equal(r.therapists.find((x) => x.id === "みお").full, false);
  assert.equal(deploys.length, 2);
});

t("公開の空き状況：手動の✖は busy（担当者・時間だけ）に入り、満了の人は full に名前が入る", () => {
  const { g } = setup();
  g.adminSlotSet({ date: "2026/10/7", therapistId: "みお", mins: [1140, 1170, 1200, 1230, 1260, 1290, 1320, 1350], blocked: true });
  g.adminSlotSet({ date: "2026/10/7", therapistId: "さら", mins: [1500], blocked: true }); // 翌1:00 は枠外だが保存はできる
  g.__ledger = [];
  const out = g.availabilityResponse_({ date: "2026/10/7" });
  const j = JSON.parse(out.s);
  assert.equal(j.ok, true);
  const mio = j.busy.filter((b) => b.th === "みお");
  assert.equal(mio.length, 1);
  assert.equal(mio[0].st, "blocked");
  assert.equal(g.fmtJst(mio[0].s), "2026/10/07 19:00");
  assert.equal(g.fmtJst(mio[0].e), "2026/10/07 23:00");
  assert.deepEqual(Object.keys(mio[0]).sort(), ["e", "s", "st", "th"]); // 個人情報なし
  assert.deepEqual(j.full, ["みお"]);
});

t("公開の空き状況：予約と準備時間だけで埋まっても満了。過ぎた枠は数えない", () => {
  const { g } = setup("21:10");
  const ms = (l) => g.parseJstDateTime("2026/10/7", l);
  g.__ledger = [{ id: "B1", therapistId: "みお", status: "confirmed", startAt: ms("21:00"), endAt: ms("22:30") }];
  // 残り：21:00(bk) 21:30(bk) 22:00(bk) 22:30(準備 22:30〜22:50)
  const j = JSON.parse(g.availabilityResponse_({ date: "2026/10/7" }).s);
  assert.deepEqual(j.full, ["みお"]);
});

t("createBooking: WEB・LINE は手動の✖に重なると断る。電話（店の登録）は通す。✖の外は通す", () => {
  const { g } = setup("12:00");
  g.adminSlotSet({ date: "2026/10/7", therapistId: "みお", mins: [1230], blocked: true }); // 20:30〜21:00
  g.adminSlotSet({ date: "2026/10/7", therapistId: "さら", mins: [1470], blocked: true }); // 翌0:30〜翌1:00
  const base = { dateStr: "2026/10/7", course: "60分コース", customerName: "x" };
  const ng = g.createBooking({ ...base, timeLabel: "20:00", source: "WEB", therapistName: "みお", tel: "1" });
  assert.equal(ng.ok, false);
  assert.match(ng.reason, /ご案内できません/);
  assert.equal(g.createBooking({ ...base, timeLabel: "20:45", source: "LINE", therapistName: "みお", tel: "2" }).ok, false);
  assert.equal(g.createBooking({ ...base, timeLabel: "翌0:00", source: "WEB", therapistName: "さら", tel: "3" }).ok, false); // 深夜（翌）も営業日の✖を見る
  assert.equal(g.createBooking({ ...base, timeLabel: "19:30", source: "WEB", therapistName: "みお", tel: "4" }).ok, true); // 19:30〜20:30 は接するだけ
  assert.equal(g.createBooking({ ...base, timeLabel: "20:30", source: "電話", therapistName: "みお", tel: "5", asConfirmed: true }).ok, true);
});

t("古い日の✖は保存のときに消える（7日より前）", () => {
  const { g, props } = setup();
  props.SLOTX_20260901 = JSON.stringify({ みお: [1200] });
  props.SLOTX_20261005 = JSON.stringify({ みお: [1200] });
  const P = g.PropertiesService.getScriptProperties();
  g.props_ = () => ({ ...P, getKeys: () => Object.keys(props) });
  g.adminSlotSet({ date: "2026/10/7", therapistId: "みお", mins: [1200], blocked: true });
  assert.equal(props.SLOTX_20260901, undefined);
  assert.notEqual(props.SLOTX_20261005, undefined);
});

console.log(`\n${passed} 件すべて合格`);
