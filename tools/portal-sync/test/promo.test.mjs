import test from "node:test";
import assert from "node:assert/strict";
import { pastPromoDays, tonight, promoDecision, promoTexts, siteInput, examples, PROMO } from "../src/promo.mjs";
import { RT_LIMITS } from "../src/estama-realtime.mjs";

const H = (h, m = 0) => h * 60 + m;
const shifts = [{ key: "めぐみ", name: "めぐみ", start: H(19), end: H(25) }];
const at17 = H(17, 7);

test("これまでに出した日：割引の元データ（1日だけの本日限定）と記録", () => {
  const offers = { items: [{ id: "honjitsu1207", since: "2026-12-07", until: "2026-12-07" }, { id: "shinki", since: "2026-11-01", until: "" }, { id: "honjitsu1209", since: "2026-12-09", until: "2026-12-09" }] };
  const state = { days: { "2026-12-12": { go: true }, "2026-12-13": { go: false } } };
  assert.deepEqual(pastPromoDays(offers, state), ["2026-12-07", "2026-12-09", "2026-12-12"]);
});

test("今夜これからの出勤と空き", () => {
  assert.deepEqual(tonight({ shifts, windows: [{ start: H(19), end: H(25) }], nowMin: at17 }), { remain: 360, free: 360 });
  assert.deepEqual(tonight({ shifts: [{ start: H(12), end: H(18) }], windows: [], nowMin: H(17) }), { remain: 60, free: 0 });
});

test("出すのは：夕方・空きが半分以上・直近2日なし・週2回まで", () => {
  const all = { start: H(19), end: H(25) };
  const base = { today: "2026-12-12", nowMin: at17, shifts, windows: [all], history: ["2026-12-05", "2026-12-09"] };
  assert.equal(promoDecision(base).go, true);
  assert.equal(promoDecision({ ...base, nowMin: H(15) }).go, false);
  assert.equal(promoDecision({ ...base, nowMin: H(19) }).go, false);
  assert.equal(promoDecision({ ...base, decided: true }).go, false);
  assert.match(promoDecision({ ...base, today: "2026-12-11" }).reason, /直近2日/);
  assert.match(promoDecision({ ...base, today: "2026-12-10" }).reason, /直近2日/);
  assert.match(promoDecision({ ...base, history: ["2026-12-06", "2026-12-08"], today: "2026-12-11" }).reason, /週2回/);
  assert.match(promoDecision({ ...base, windows: [{ start: H(19), end: H(21) }] }).reason, /半分未満/);
  assert.equal(promoDecision({ ...base, windows: [{ start: H(19), end: H(22) }] }).go, true); // ちょうど半分
  assert.match(promoDecision({ ...base, shifts: [{ start: H(17), end: H(18) }], windows: [] }).reason, /少ない/);
  assert.match(promoDecision({ ...base, history: ["2026-12-12"] }).reason, /もう出しています/);
  assert.match(promoDecision({ ...base, history: ["2026-12-07", "2026-12-09"] }).reason, /週2回/); // 12/7・12/9 を出した週の 12/12 は出さない
});

test("上限は 4,000円", () => assert.equal(PROMO.amount <= 4000, true));

test("料金の例は料金表の 90分・120分 だけ（推測しない）", () => {
  const price = { courses: [{ title: "60分コース", price: 13000 }, { title: "90分コース", price: 18000 }, { title: "120分コース", price: 23000 }] };
  assert.deepEqual(examples(price, 4000), [{ min: "90分", before: 18000, after: 14000 }, { min: "120分", before: 23000, after: 19000 }]);
  assert.deepEqual(examples({}, 4000), []);
});

test("文章：12/9 と同じ条件・日付と出勤入り・リアルタイム集客の上限内", () => {
  const price = { courses: [{ title: "90分コース", price: 18000 }, { title: "120分コース", price: 23000 }] };
  const many = ["さら", "めぐみ", "ここあ", "みか", "あい"].map((n, i) => ({ name: n, start: H(18 + i), end: H(25) }));
  const t = promoTexts({ today: "2026-12-12", shifts: many, nowMin: at17, price });
  assert.equal(t.news.title, "【本日限定】全コース4,000円OFF✨");
  assert.match(t.news.body, /本日12\/12\(土\)限定/);
  assert.match(t.news.body, /90分 18,000円 → 14,000円/);
  assert.match(t.news.body, /指名料・オプション・延長は対象外/);
  assert.match(t.news.body, /さらさん 18:00〜翌1:00/);
  assert.equal(t.realtime.title, "【本日12/12限定】全コース4,000円OFF");
  assert.ok([...t.realtime.title].length <= RT_LIMITS.title);
  assert.ok([...t.realtime.body].length <= RT_LIMITS.body);
  assert.match(t.coupon.title, /本日12\/12限定/);
  assert.match(t.rx, /本日限定クーポン/);
  assert.ok(!/あい/.test(t.news.body)); // 載せるのは4人まで
});

test("自社サイトへ渡す印", () => {
  assert.equal(siteInput({ days: { "2026-12-12": { go: true, amount: 4000 } } }, "2026-12-12"), "2026-12-12|4000");
  assert.equal(siteInput({ days: { "2026-12-12": { go: false, amount: 0 } } }, "2026-12-12"), "");
  assert.equal(siteInput({ days: { "2026-12-11": { go: true, amount: 4000 } } }, "2026-12-12"), "");
  assert.equal(siteInput(null, "2026-12-12"), "");
});
