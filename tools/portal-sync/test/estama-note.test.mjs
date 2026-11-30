// エステ魂：写メNoteの文章・カテゴリ・二重投稿の目印、即セラの対象と呼びかけ（通信しない）
import test from "node:test";
import assert from "node:assert/strict";
import { noteBody, noteTitle, noteCategory, noteMark } from "../src/estama-note.mjs";
import { soonWindows, sokuMessage } from "../src/estama-soku.mjs";

test("写メNote：タイトルは最初の行（30字まで）、古い日記は元の日付を先頭に", () => {
  const now = Date.parse("2026-11-30T21:00:00+09:00");
  assert.equal(noteTitle("おはようございます🤍\n今日も出勤です"), "おはようございます🤍");
  assert.equal([...noteTitle("あ".repeat(40))].length, 30);
  assert.equal(noteBody({ at: "2026-11-25 11:38", text: "本日も出勤しました" }, now), "11/25の日記より\n\n本日も出勤しました");
  assert.equal(noteBody({ at: "2026-11-30 19:00", text: "本日も出勤しました" }, now), "本日も出勤しました");
});

test("写メNote：出勤のお知らせは「出勤情報」、それ以外は「日常」", () => {
  assert.equal(noteCategory("明日出勤するよ〜 空き枠あります"), "3");
  assert.equal(noteCategory("昨日はありがとうございました"), "1");
});

test("二重投稿の目印：空白を除いた先頭20字（元の文章）", () => {
  assert.equal(noteMark("はじめまして ✨ 今日から こちらのお店で お世話になります"), "はじめまして✨今日からこちらのお店でお世");
});

test("即セラ：60分以内に始まる空きがある人だけ、呼びかけは20字まで", () => {
  const w = [{ name: "さら", start: 13 * 60 + 30, end: 15 * 60 }, { name: "みか", start: 20 * 60, end: 26 * 60 }, { name: "さら", start: 17 * 60, end: 19 * 60 }];
  assert.deepEqual(soonWindows(w, 13 * 60).map((x) => x.name), ["さら"]);
  assert.deepEqual(soonWindows(w, 19 * 60 + 10).map((x) => x.name), ["さら", "みか"]);
  assert.equal(sokuMessage({ start: 20 * 60 + 40 }), "本日20:40〜ご案内できます");
  assert.ok([...sokuMessage({ start: 25 * 60 })].length <= 20);
});

test("二重投稿：本人が1行目を変えて同じ内容を出していても見つける（短いあいさつの行は使わない）", async () => {
  const { noteMarks } = await import("../src/estama-note.mjs");
  const src = "本日、出勤です💗\nはじめまして✨\n今日からこちらのお店でお世話になります☺️\nよろしくお願いします";
  const existing = "はじめまして✨ 今日からこちらのお店でお世話になります☺️ お部屋がとっても綺麗で".replace(/\s+/g, "");
  assert.ok(noteMarks(src).some((m) => existing.includes(m)));
  assert.ok(!noteMarks("おはようございます🤍\n今日はいいお天気").some((m) => "おはようございます🤍昨日はありがとう".includes(m)));
});

test("ご案内状況：出勤前・出勤中・退勤後", async () => {
  const { phaseOf, STATUS } = await import("../src/estama-gonow.mjs");
  const sh = { start: 13 * 60, end: 19 * 60 };
  assert.equal(phaseOf(sh, 12 * 60), "before");
  assert.equal(phaseOf(sh, 13 * 60), "now");
  assert.equal(phaseOf(sh, 18 * 60 + 59), "now");
  assert.equal(phaseOf(sh, 19 * 60), "after");
  assert.equal(phaseOf(null, 600), null);
  assert.equal(STATUS.now, "1");
});
