/* 分析（adminInsights / insightsFrom_）：確定だけ・きっかけ・曜日×時間帯（朝6時までは前の営業日） */
import test from "node:test";
import assert from "node:assert/strict";
import { load, plain } from "./harness.mjs";

const J = (s) => Date.parse(s + "+09:00");
function setup() {
  const ctx = load({}, {});
  return ctx;
}
const row = (o) => ({ status: "confirmed", source: "WEB", price: 18000, durationMin: 90, staffMemo: "", ...o });

test("きっかけをスタッフメモから読む", () => {
  const ctx = setup();
  assert.equal(ctx.howOf_("フリガナ:ヤマダ / 支払:現金 / きっかけ:エステ魂 / ご希望:静かめ"), "エステ魂");
  assert.equal(ctx.howOf_("きっかけ:駅ちか"), "駅ちか");
  assert.equal(ctx.howOf_("支払:現金"), "");
});

test("確定だけを数え、きっかけ別・曜日×時間帯に分ける", () => {
  const ctx = setup();
  const now = J("2026-12-15T12:00:00");
  const rows = [
    row({ startAt: J("2026-12-14T14:00:00"), staffMemo: "きっかけ:エステ魂" }), // 月 14時
    row({ startAt: J("2026-12-14T20:30:00"), staffMemo: "支払:現金 / きっかけ:エステ魂", price: 23000 }), // 月 20時
    row({ startAt: J("2026-12-13T02:00:00"), source: "電話", staffMemo: "きっかけ:駅ちか" }), // 日 2時 → 土の 26時
    row({ startAt: J("2026-12-12T15:00:00") }), // 未記入
    row({ startAt: J("2026-12-14T16:00:00"), status: "cancelled", staffMemo: "きっかけ:エステ魂" }), // キャンセルは数えない
    row({ startAt: J("2026-12-16T16:00:00"), staffMemo: "きっかけ:エステ魂" }), // これから先の予約は数えない
    row({ startAt: J("2026-10-01T16:00:00"), staffMemo: "きっかけ:エステ魂" }), // 期間外
  ];
  const r = plain(ctx.insightsFrom_(rows, now, 8));
  assert.equal(r.total, 4);
  assert.deepEqual(r.how[0], { how: "エステ魂", count: 2, sales: 41000 });
  assert.ok(r.how.some((x) => x.how === "未記入" && x.count === 1));
  assert.deepEqual(r.channel, { WEB: 3, 電話: 1 });
  assert.deepEqual(r.grid["1:14"], { count: 1, minutes: 90 });
  assert.equal(r.grid["1:20"].count, 1);
  assert.equal(r.grid["6:26"].count, 1); // 日曜2時は土曜の26時
  assert.equal(r.dows[1], 2);
  assert.equal(r.hours.max, 26);
});
