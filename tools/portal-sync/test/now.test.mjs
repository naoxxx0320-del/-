// 今すぐの欄・リアルタイム集客・リラクシィ店舗の本日の出勤（通信しない部分）
import test from "node:test";
import assert from "node:assert/strict";
import { slotActive } from "../src/now-status.mjs";
import { realtimeText, RT_LIMITS } from "../src/estama-realtime.mjs";
import { dailyText, due } from "../src/rx-shop-daily.mjs";

test("即ヒメの枠：「～ HH:MM 迄」がまだ先なら設定中", () => {
  assert.equal(slotActive("[～ 21:52 迄]", 21 * 60 + 10), true);
  assert.equal(slotActive("[～ 21:52 迄]", 21 * 60 + 52), false);
  assert.equal(slotActive("[～ 21:52 迄]", 22 * 60), false);
  assert.equal(slotActive("[～ 00:20 迄]", 23 * 60 + 50), true); // 日付をまたぐ
  assert.equal(slotActive("", 600), false);
});

test("リアルタイム集客の文章：題名30字・内容300字まで、締めの一文を差し替える", () => {
  const post = { title: "【本日の空き】かのん 20:30〜", body: "本日12/1(火)、ご案内できるお時間です（20:10時点）。\n\n・かのん　20:30〜21:30\n\nご予約の状況により、埋まっている場合がございます。お早めにお問い合わせください。\nご予約・お問い合わせを心よりお待ちしております。" };
  const r = realtimeText(post);
  assert.equal(r.title, post.title);
  assert.ok([...r.body].length <= RT_LIMITS.body);
  assert.match(r.body, /・かのん　20:30〜21:30/);
  assert.match(r.body, /ご予約お待ちしております。$/);
  assert.doesNotMatch(r.body, /心より/);
  const long = realtimeText({ title: "あ".repeat(40), body: Array.from({ length: 30 }, (_, i) => `・セラピスト${i}　12:00〜20:00`).join("\n") });
  assert.equal([...long.title].length, 30);
  assert.ok([...long.body].length <= 300);
});

test("リラクシィ店舗の本日の出勤：早い順・1人1行", () => {
  const t = dailyText("2026-12-02", [{ name: "かのん", start: 900, end: 1290 }, { name: "さら", start: 720, end: 1110 }, { name: "さら", start: 720, end: 1110 }, { name: "ひなた", start: 1260, end: 1740 }]);
  assert.equal(t, "【本日の出勤】12/2(水)\n\nさら　12:00〜18:30\nかのん　15:00〜21:30\nひなた　21:00〜翌5:00\n\nご予約お待ちしております🌸");
  assert.equal(dailyText("2026-12-02", []), null);
});

test("リラクシィ店舗の本日の出勤：10時以降・最後の退勤の2時間前まで・1日1回", () => {
  const shifts = [{ name: "さら", start: 720, end: 1110 }];
  assert.equal(due({ nowMin: 9 * 60 + 59, shifts, done: false }), false);
  assert.equal(due({ nowMin: 10 * 60 + 7, shifts, done: false }), true);
  assert.equal(due({ nowMin: 10 * 60 + 7, shifts, done: true }), false);
  assert.equal(due({ nowMin: 1110 - 120, shifts, done: false }), true);
  assert.equal(due({ nowMin: 1110 - 119, shifts, done: false }), false);
  assert.equal(due({ nowMin: 700, shifts: [], done: false }), false);
});
