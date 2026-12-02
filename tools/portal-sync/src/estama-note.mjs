#!/usr/bin/env node
// 写メ日記：02（ゼロツー）の公開の日記を、エステ魂の「写メNote」（魂セラピスト・本人のアカウント）へ転載する
//   node src/estama-note.mjs plan          … 転載する予定を表示するだけ
//   node src/estama-note.mjs run [--max n] … 古い順に転載する（1回の実行で最大 n 件、既定 4）
// 了承：エステ魂（オーナーが電話で確認。写メNoteの自動投稿も含む・2026-11-30）・02 運営・セラピスト全員。写真・文章は本人の投稿どおり。
// しくみ：お店の管理画面「魂セラピスト」の「本人の代わりにログイン」で本人として入り、写メNote「Noteを書く」から投稿する
//   （代わりのログイン中もお店の管理画面のログインは切れない）。魂セラピストが「利用中」の人だけ。
//   対象：02 の公開の日記（フォロワー限定・動画は除く）の直近30日分。6時間より前の日記は本文の先頭に「11/24の日記より」と元の日付を入れる。
//   本人の写メNoteに同じ文章がすでにあれば投稿しない（本人が直接投稿している場合の二重投稿を防ぐ。本文はお店の公開ページで見る）。
//   1日10回の上限を使い切った人は次の日に回す。写真は切り抜きの画面で「追加する」。
// 記録：out/estama-note-state.json（転載した 02 の投稿番号）、out/estama-note-log.txt
import { readFileSync, writeFileSync, mkdirSync, appendFileSync, existsSync, statSync, unlinkSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { loadSource } from "./source.mjs";
import { fetchDiary, imageAsJpeg } from "./diary-post.mjs";

const HERE = join(dirname(fileURLToPath(import.meta.url)), "..");
const OUT = join(HERE, "out");
const STATE = join(OUT, "estama-note-state.json");
const LOCK = join(OUT, "estama-note.lock");
const BACKLOG_DAYS = 30;
const log = (s) => { console.log(s); mkdirSync(OUT, { recursive: true, mode: 0o700 }); appendFileSync(join(OUT, "estama-note-log.txt"), `${new Date().toISOString()} ${s}\n`); };
const readJSON = (p, fb) => { try { return JSON.parse(readFileSync(p, "utf8")); } catch { return fb; } };
const atMs = (at) => Date.parse(String(at).replace(" ", "T").slice(0, 16) + ":00+09:00");
const norm = (t) => String(t || "").replace(/\s+/g, "");

/** 本文（2000字まで）。6時間より前の日記は元の日付を先頭に入れる */
export function noteBody(d, nowMs = Date.now()) {
  const text = String(d.text || "").trim();
  const ms = atMs(d.at);
  const m = String(d.at).match(/^\d{4}-(\d{2})-(\d{2})/);
  const body = Number.isFinite(ms) && nowMs - ms > 6 * 3600e3 && m ? `${+m[1]}/${+m[2]}の日記より\n\n${text}` : text;
  return [...body].length > 2000 ? [...body].slice(0, 1999).join("") + "…" : body;
}
/** タイトル（30字まで・必須）：本文の最初の行。空なら「写メ日記」 */
export function noteTitle(text) {
  const first = String(text || "").split("\n").map((l) => l.trim()).find(Boolean) || "写メ日記";
  return [...first].length > 30 ? [...first].slice(0, 29).join("") + "…" : first;
}
/** カテゴリ：出勤のお知らせらしければ「出勤情報」（3）、それ以外は「日常」（1） */
export const noteCategory = (text) => (/出勤|空き枠|ご案内|待機|スケジュール|schedule/i.test(String(text || "")) ? "3" : "1");
/** 二重投稿を見分ける目印（空白を除いた先頭20字。元の文章で見る） */
export const noteMark = (text) => [...norm(text)].slice(0, 20).join("");
/** 二重投稿を見分ける目印の候補：先頭20字と、本文の中の長めの行（空白を除いて12字以上）の先頭15字。
 *  本人が1行目を変えて同じ内容を投稿している場合も見つけるため。短いあいさつの行は、別の日記と取り違えないよう使わない */
export function noteMarks(text) {
  const lines = String(text || "").split("\n").map((l) => norm(l)).filter((l) => [...l].length >= 12).map((l) => [...l].slice(0, 15).join(""));
  return [...new Set([noteMark(text), ...lines.slice(0, 4)])].filter(Boolean);
}

async function proxyLogin(page, name) {
  await page.goto("https://estama.jp/admin/tamathera/therapist/", { waitUntil: "load" }); await page.waitForTimeout(2500);
  if (/login/.test(page.url())) throw new Error("エステ魂にログインしていません");
  const btn = page.locator(`button.btn-proxy-login[data-cast-name='${name}'][data-cast-state='active']`);
  if ((await btn.count()) !== 1) throw new Error(`魂セラピストで「${name}」が利用中ではありません（代わりにログインできません）`);
  const castId = await btn.getAttribute("data-cast-id");
  // 「本人の代わりにログイン」は新しいタブで開く。開いたタブで本人のログインが済んだら閉じ、同じブラウザのまま本人の画面へ進む
  const [tab] = await Promise.all([page.context().waitForEvent("page", { timeout: 30000 }).catch(() => null), btn.click()]);
  if (tab) { await tab.waitForLoadState("load").catch(() => {}); await tab.waitForTimeout(2500); await tab.close().catch(() => {}); }
  await page.goto("https://estama.jp/tamathera/", { waitUntil: "load" }); await page.waitForTimeout(2500);
  const who = await page.evaluate(() => (document.body.innerText.match(/【([^】]+)】さんにログイン中/) || [])[1] || null);
  if (who !== name) throw new Error(`「${name}」として入れませんでした（今は ${who || "不明"}）`);
  return castId;
}
/** 本人の写メNoteに同じ文章があるか。一覧（管理）は題名だけなので、本文が出るお店の公開ページ「セラピスト写メNote」で見る */
async function noteHas(page, castId, text) {
  await page.goto(`https://estama.jp/shop/52057/bloglist/?cast_id=${encodeURIComponent(castId)}`, { waitUntil: "domcontentloaded", timeout: 60000 }); await page.waitForTimeout(3000);
  const page_ = norm(await page.evaluate(() => document.body.innerText));
  return noteMarks(text).some((m) => page_.includes(m));
}

async function postOne(page, d) {
  const castId = await proxyLogin(page, d.disp);
  if (await noteHas(page, castId, d.text)) return { ok: true, already: true };
  // 1日の投稿は10回まで。残りがなければ、その人は次の日に回す
  await page.goto("https://estama.jp/tamathera/diary/", { waitUntil: "load" }); await page.waitForTimeout(2000);
  const left = Number((((await page.evaluate(() => document.body.innerText)).match(/本日残り\s*(\d+)\s*回/) || [])[1]));
  if (left === 0) { const e = new Error("今日の写メNoteの投稿回数（10回）を使い切っています"); e.skip = true; throw e; }
  await page.goto("https://estama.jp/tamathera/diary/post/", { waitUntil: "load" }); await page.waitForTimeout(2500);
  const who = await page.evaluate(() => (document.body.innerText.match(/【([^】]+)】さんにログイン中/) || [])[1] || null);
  if (who !== d.disp) throw new Error(`投稿画面が「${d.disp}」ではありません（${who || "不明"}）`);
  const form = page.locator("form").filter({ has: page.locator("textarea[name=content]") });
  if ((await form.count()) !== 1) throw new Error("写メNoteの入力欄が見つかりません");
  await form.locator("input[name=title]").fill(noteTitle(d.text));
  const cat = form.locator(`input[type=radio][name=category_id][value='${noteCategory(d.text)}']`);
  const lbl = cat.locator("xpath=ancestor::label[1]");
  if (await lbl.count()) await lbl.click(); else await cat.check({ force: true });
  if (!(await cat.isChecked())) throw new Error("カテゴリを選べません");
  await form.locator("textarea[name=content]").fill(noteBody(d));
  if (d.images.length) {
    const bufs = [];
    for (const [i, u] of d.images.slice(0, 3).entries()) { const b = await imageAsJpeg(page, u); if (!b) throw new Error("02 の写真を読めませんでした"); bufs.push({ name: `diary-${d.id}-${i + 1}.jpg`, mimeType: "image/jpeg", buffer: b }); }
    await page.locator("#diary-photo-files").setInputFiles(bufs);
    await page.waitForTimeout(2500);
    // 写真ごとに切り抜きの画面（「端末から選ぶ」）が開くので、そのまま「追加する」
    for (let i = 0; i < 6; i++) {
      const modal = page.locator("#photo-crop-modal");
      if (!(await modal.count()) || !(await modal.isVisible())) break;
      const add = modal.locator("button", { hasText: "追加する" });
      if (!(await add.count())) throw new Error("写真の「追加する」が見つかりません");
      await add.first().click(); await page.waitForTimeout(2500);
    }
    if (await page.locator("#photo-crop-modal").isVisible().catch(() => false)) throw new Error("写真の切り抜き画面が閉じません");
  }
  const now = form.locator("input[type=radio][name=schedule_mode][value='now']");
  if ((await now.count()) && !(await now.isChecked())) { const l = now.locator("xpath=ancestor::label[1]"); if (await l.count()) await l.click(); else await now.check({ force: true }); }
  const seen = [];
  const onDialog = async (x) => { seen.push(x.message()); try { if (/投稿|公開|よろしい/.test(x.message())) await x.accept(); else await x.dismiss(); } catch {} };
  page.on("dialog", onDialog);
  try {
    const btn = form.locator("button[type=submit]", { hasText: "投稿する" });
    if ((await btn.count()) !== 1) throw new Error("「投稿する」が見つかりません");
    await Promise.all([page.waitForLoadState("domcontentloaded").catch(() => {}), btn.click()]);
    await page.waitForTimeout(4000);
  } finally { page.off("dialog", onDialog); }
  const err = await page.evaluate(() => [...document.querySelectorAll(".vali_error, .all_vali li, .error, .alert-danger, .text-danger")].filter((e) => e.offsetParent !== null).map((e) => e.textContent.trim()).filter(Boolean).join(" / "));
  if (err) throw new Error(`エステ魂が受け付けませんでした：${err.slice(0, 120)}`);
  return { ok: await noteHas(page, castId, d.text), already: false, dialogs: seen };
}

async function main() {
  const cmd = process.argv[2] || "plan";
  const max = Number(process.argv[process.argv.indexOf("--max") + 1]) || 4;
  const config = JSON.parse(readFileSync(join(HERE, "config.local.json"), "utf8"));
  const state = readJSON(STATE, { posted: [] });
  const { roster } = await loadSource(config);
  const cut = Date.now() - BACKLOG_DAYS * 86400e3;
  const all = (await fetchDiary(roster)).filter((d) => atMs(d.at) >= cut).sort((a, b) => (a.at < b.at ? -1 : 1));
  const posted = new Set(state.posted);
  const { isRetired } = await import("./retired.mjs");
  const todo = all.filter((d) => !posted.has(d.id) && !isRetired(d.disp) && !isRetired(d.name)); // 退店した人は転載しない
  if (cmd === "plan") {
    console.log(`エステ魂 写メNote：転載予定 ${todo.length}件`);
    for (const d of todo) console.log(`  ${d.at} ${d.disp}：${noteTitle(d.text)}（写真 ${Math.min(3, d.images.length)}枚・${noteCategory(d.text) === "3" ? "出勤情報" : "日常"}）`);
    return;
  }
  if (cmd !== "run") throw new Error("使い方：node src/estama-note.mjs plan | run [--max n]");
  if (!todo.length) { console.log("エステ魂 写メNote：新しい日記はありません"); return; }
  if (existsSync(LOCK) && Date.now() - statSync(LOCK).mtimeMs < 40 * 60e3) { console.log("エステ魂 写メNote：ほかの転載が動いているため、次の回にします"); return; }
  mkdirSync(OUT, { recursive: true, mode: 0o700 }); writeFileSync(LOCK, String(process.pid));
  const save = () => writeFileSync(STATE, JSON.stringify(state, null, 1));
  const { chromium } = await import("playwright");
  const b = await chromium.connectOverCDP(config.browserCdpUrl || "http://127.0.0.1:9333", { timeout: 5000 }).catch(() => null);
  if (!b) { try { unlinkSync(LOCK); } catch {} throw new Error("作業用ブラウザが開いていません（node src/browser.mjs で開いてください）"); }
  const page = await b.contexts()[0].newPage();
  try {
    for (const d of todo.slice(0, max)) {
      const label = `${d.disp}「${noteTitle(d.text)}」`;
      try {
        const r = await postOne(page, d);
        if (r.ok) { state.posted.push(d.id); save(); log(`エステ魂 写メNote：${r.already ? "同じ文章がすでにあるため記録だけしました" : "転載し、写メNoteで確認しました"}：${label}（写真 ${Math.min(3, d.images.length)}枚）`); }
        else log(`エステ魂 写メNote：投稿の操作はしましたが、写メNoteで確認できません（次の回で確かめます）：${label}${r.dialogs && r.dialogs.length ? "［" + r.dialogs.join(" / ") + "］" : ""}`);
      } catch (e) {
        if (e.skip) { log(`エステ魂 写メNote：${label}は次の日に回します（${e.message}）`); continue; }
        log(`エステ魂 写メNote：止まりました（${label}：${e.message}）`); process.exitCode = 1; break;
      }
    }
  } finally { save(); try { unlinkSync(LOCK); } catch {} await page.close().catch(() => {}); await b.close().catch(() => {}); }
}
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main().catch((e) => { log("エステ魂 写メNote：止まりました：" + e.message); process.exitCode = 1; });
