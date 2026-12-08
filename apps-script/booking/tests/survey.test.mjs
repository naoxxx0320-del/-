/* お客様アンケート（surveySubmit_ / adminSurveyList / adminSurveyCouponUse）：検証・クーポン発行・重複・使用済み */
import test from "node:test";
import assert from "node:assert/strict";
import { load, plain } from "./harness.mjs";

function setup() {
  const sheets = {};
  const mails = [];
  const ctx = load(sheets, { STORE_EMAIL: "store@example.com", TEST_MODE: "false" }, {
    GmailApp: { sendEmail: (to, subject, body) => mails.push({ to, subject, body }) },
  });
  ctx.ledgerBook_ = ctx.book_;
  ctx.nowMs_ = () => Date.parse("2026-12-08T12:00:00+09:00");
  return { ctx, sheets, mails };
}
const ok = {
  name: "やまだ", tel: "090-1234-5678", visitDate: "2026-12-07", therapist: "さら", course: "90分コース", agree: true,
  scores: { overall: 5, skill: 5, manner: 4, room: 4, reception: 5, price: 3 },
  again: "ぜひまた利用したい", next: "同じセラピストを指名したい", from: ["エステ魂", "公式サイト", "あやしい"], nps: 9,
  good: "丁寧でした", improve: "", message: "ありがとう",
};

test("回答：アンケートシートに記録し、クーポン番号（60日・2,000円）を発行して店舗へメール", () => {
  const { ctx, sheets, mails } = setup();
  const r = plain(ctx.surveySubmit_(ok));
  assert.equal(r.ok, true);
  assert.match(r.code, /^AD-[A-Z2-9]{4}-[A-Z2-9]{4}$/);
  assert.equal(r.until, "2027-02-06");
  assert.equal(r.amount, 2000);
  const v = sheets["アンケート"].v;
  assert.equal(v[0][1], "クーポン番号");
  const row = plain(v[1]);
  assert.equal(row[1], r.code);
  assert.equal(row[6], "09012345678"); // 電話番号は数字だけ・文字列で
  assert.equal(row[7], "2026-12-07");
  assert.deepEqual(row.slice(10, 16), [5, 5, 4, 4, 5, 3]);
  assert.equal(row[18], "エステ魂・公式サイト"); // 決まった選択肢以外は捨てる
  assert.equal(mails.length, 1);
  assert.match(mails[0].subject, /アンケート/);
  assert.doesNotMatch(mails[0].body, /09012345678|090-1234-5678/); // メールに電話番号を書かない
});

test("同じ電話番号・同じ来店日は、同じクーポン番号を返す（2枚目を出さない）", () => {
  const { ctx, sheets, mails } = setup();
  const a = plain(ctx.surveySubmit_(ok));
  const b = plain(ctx.surveySubmit_({ ...ok, tel: "09012345678", good: "2回目" }));
  assert.equal(b.code, a.code);
  assert.equal(b.duplicate, true);
  assert.equal(sheets["アンケート"].v.length, 2);
  assert.equal(mails.length, 1);
  const c = plain(ctx.surveySubmit_({ ...ok, visitDate: "2026-12-01" }));
  assert.notEqual(c.code, a.code);
});

test("入力の確認：電話番号・評価・同意・先の日付・いたずら", () => {
  const { ctx, sheets } = setup();
  assert.match(ctx.surveySubmit_({ ...ok, tel: "123" }).reason, /電話番号/);
  assert.match(ctx.surveySubmit_({ ...ok, scores: { ...ok.scores, room: 0 } }).reason, /清潔感/);
  assert.match(ctx.surveySubmit_({ ...ok, agree: false }).reason, /同意/);
  assert.match(ctx.surveySubmit_({ ...ok, visitDate: "2026-12-20" }).reason, /先の日付/);
  assert.match(ctx.surveySubmit_({ ...ok, again: "" }).reason, /また利用/);
  assert.equal(plain(ctx.surveySubmit_({ ...ok, website: "spam" })).ok, true);
  assert.equal(sheets["アンケート"], undefined); // どれも記録しない
});

test("管理画面：一覧（新しい順）・平均点、クーポンを使用済みに（2回目・期限切れは断る）", () => {
  const { ctx } = setup();
  const a = plain(ctx.surveySubmit_(ok));
  ctx.surveySubmit_({ ...ok, tel: "08011112222", scores: { overall: 3, skill: 3, manner: 2, room: 4, reception: 3, price: 1 } });
  const L = plain(ctx.adminSurveyList());
  assert.equal(L.count, 2);
  assert.equal(L.avg.overall, 4);
  assert.equal(L.avg.price, 2);
  assert.equal(L.rows[0].tel, "08011112222");
  const u = plain(ctx.adminSurveyCouponUse(a.code.toLowerCase(), "BK123 90分"));
  assert.equal(u.ok, true);
  assert.match(plain(ctx.adminSurveyCouponUse(a.code)).reason, /使用済み/);
  assert.match(plain(ctx.adminSurveyCouponUse("AD-XXXX-XXXX")).reason, /見つかりません/);
  ctx.nowMs_ = () => Date.parse("2027-03-01T12:00:00+09:00");
  const b = plain(ctx.adminSurveyList()).rows[0].code;
  assert.match(plain(ctx.adminSurveyCouponUse(b)).reason, /有効期限/);
});
