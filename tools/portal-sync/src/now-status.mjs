#!/usr/bin/env node
// 「今すぐ案内できる人」の欄に、出勤中で空きのある人を毎時入れる（オーナーの依頼・各サイトに電話で確認済み 2026-12-01）
//   エステラブ「今スグご案内」：「今スグご案内できるセラピスト」の一覧に60分表示（6枠）
//   駅ちか「即ヒメ」：即ヒメのページで45分上位表示（3枠。「必ず今から行ける女の子を設定してください」）
//   node src/now-status.mjs plan   … 誰を入れるか表示するだけ
//   node src/now-status.mjs run    … 入れる（どちらも時間で自動で消えるので、毎時の自動実行で入れ直す）
// 対象：本日出勤で、今から15分以内に始まる60分以上の空きがある人（空き＝出勤表 − 予約の公開の空き状況。読めないときは何もしない）。
// 守ること：確認の小窓は「〇〇さんを〜に登録／設定しますか？」だけ承認し、それ以外（予約が入っている旨など）は断って止める。
//   入れたあとは画面を読み直して確かめる。予約・お客様の画面には触らない。
import { readFileSync, mkdirSync, appendFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { loadSource, displayNameMap } from "./source.mjs";
import { collectShifts, bizToday } from "./shifts.mjs";
import { freeWindows } from "./news/vacancy.mjs";
import { timeLabel } from "./news/compose.mjs";
import { soonWindows } from "./estama-soku.mjs";
import { fullNames, withoutFull } from "./full-today.mjs";

const HERE = join(dirname(fileURLToPath(import.meta.url)), "..");
const OUT = join(HERE, "out");
const log = (s) => { console.log(s); mkdirSync(OUT, { recursive: true, mode: 0o700 }); appendFileSync(join(OUT, "now-status-log.txt"), `${new Date().toISOString()} ${s}\n`); };
const pause = (page, ms) => page.waitForTimeout(ms + Math.floor(Math.random() * 400));
export const WITHIN_MIN = 15;

/** 駅ちか 即ヒメの枠の「[～ 21:52 迄]」が、今（日本時間の時計の分）から見てまだ先か */
export function slotActive(timeText, nowClockMin) {
  const m = String(timeText || "").match(/(\d{1,2}):(\d{2})/);
  if (!m) return false;
  const until = (Number(m[1]) * 60 + Number(m[2])) % 1440;
  const diff = (until - nowClockMin + 1440) % 1440;
  return diff > 0 && diff <= 12 * 60;
}

// ---- エステラブ「今スグご案内」 ----
async function eslove(page, wins, cmd) {
  const URL = "https://eslove.jp/admin/shop/therapist_right_now";
  await page.goto(URL, { waitUntil: "load" }); await pause(page, 2500);
  if (/\/admin\/login/.test(page.url())) throw new Error("エステラブにログインしていません");
  const read = () => page.evaluate(() => ({
    // 枠（削除ボタンのある行）と、出勤中のセラピストの行（登録ボタンのある行）は、どちらも .js-therapistRightNowList
    slots: [...document.querySelectorAll(".js-therapistRightNowList")].filter((r) => r.querySelector(".js-therapistRightNowDelete")).map((r) => ((r.querySelector(".js-therapistData") || {}).textContent || "").trim()),
    rows: [...document.querySelectorAll(".js-therapistRightNowList")].filter((r) => r.querySelector(".js-registrationModalOpen")).map((r) => ({ name: ((r.querySelector(".js-therapistData") || {}).textContent || "").trim(), can: true })),
  }));
  const before = await read();
  if (!before.slots.length) throw new Error("今スグご案内の枠が見つかりません。何もせずに止めました");
  const registered = (name) => before.slots.includes(name);
  const free = before.slots.filter((t) => t === "未設定").length;
  let used = 0;
  for (const w of wins) {
    const label = `${w.name}（${timeLabel(w.start)}〜${timeLabel(w.end)}）`;
    if (registered(w.name)) { log(`エステラブ 今スグご案内：${label} は登録中です（時間が切れたら次の回で入れ直します）`); continue; }
    const row = before.rows.find((r) => r.name === w.name);
    if (!row || !row.can) { log(`エステラブ 今スグご案内：${w.name} はエステラブで「出勤中」になっていないため登録できません`); continue; }
    if (used >= free) { log(`エステラブ 今スグご案内：枠が空いていないため ${w.name} は登録しません`); continue; }
    if (cmd === "plan") { console.log(`エステラブ 今スグご案内：${label} を登録できます`); used++; continue; }
    const r = page.locator(".js-therapistRightNowList", { has: page.locator(".js-registrationModalOpen") }).filter({ has: page.locator(".js-therapistData", { hasText: new RegExp(`^\\s*${w.name}\\s*$`) }) }).first();
    await r.locator(".js-registrationModalOpen").click();
    const text = page.locator(".js-selectedTherapistText");
    await page.waitForFunction(() => /登録しますか/.test((document.querySelector(".js-selectedTherapistText") || {}).textContent || ""), null, { timeout: 15000 });
    const q = ((await text.textContent()) || "").replace(/\s+/g, " ").trim();
    if (!q.startsWith(`${w.name}を「今スグご案内できるセラピスト」に登録しますか`) || /予約/.test(q)) {
      await page.locator(".js-registrationModalClose").first().click().catch(() => {});
      log(`エステラブ 今スグご案内：${w.name} は登録しませんでした（確認の文：${q.slice(0, 60)}）`);
      continue;
    }
    const res = page.waitForResponse((x) => x.request().method() === "POST" && /right_now/.test(x.url()), { timeout: 20000 }).catch(() => null);
    await page.locator(".js-rightNowRegist").first().click();
    await res; await pause(page, 3000);
    await page.goto(URL, { waitUntil: "load" }); await pause(page, 2000);
    const after = await read();
    const ok = after.slots.includes(w.name);
    log(`エステラブ 今スグご案内：${label} を${ok ? "登録しました（60分表示）" : "登録しようとしましたが、一覧に出ていません（画面で確認してください）"}`);
    if (!ok) process.exitCode = 1;
    used++;
  }
}

// ---- 駅ちか「即ヒメ」 ----
async function ekichika(page, wins, cmd, nowClockMin) {
  const URL = "https://ranking-deli.jp/admin/sokuiku/";
  await page.goto(URL, { waitUntil: "load" }); await pause(page, 2500);
  if (/\/admin\/login/.test(page.url())) throw new Error("駅ちかにログインしていません");
  const read = () => page.evaluate(() => ({
    slots: [...document.querySelectorAll(".sokuiku_set_box")].map((s) => ({
      title: ((s.querySelector(".setboxTitle, .setboxTitle1") || {}).textContent || "").trim(),
      time: ((s.querySelector(".time_info") || {}).textContent || "").trim(),
      who: ((s.querySelector("img.girlimage") || {}).alt || "").replace(/さんの.*$/, ""),
    })),
    girls: [...document.querySelectorAll("#girls-list-box li.girls-cell")].map((li) => ({ id: li.id, name: ((li.querySelector(".girl-name") || {}).textContent || "").trim(), now: li.classList.contains("state-now") })),
  }));
  const before = await read();
  if (before.slots.length !== 3) throw new Error(`即ヒメの枠が ${before.slots.length} 個です（3個のはず）。何もせずに止めました`);
  for (const w of wins) {
    const label = `${w.name}（${timeLabel(w.start)}〜${timeLabel(w.end)}）`;
    const cur = await read();
    const mine = cur.slots.findIndex((s) => s.who === w.name);
    if (mine >= 0 && slotActive(cur.slots[mine].time, nowClockMin)) { log(`駅ちか 即ヒメ：${label} は設定中です（${cur.slots[mine].time}）`); continue; }
    const girl = cur.girls.find((g) => g.name === w.name);
    if (!girl || !girl.now) { log(`駅ちか 即ヒメ：${w.name} は駅ちかで「出勤中」になっていないため設定できません`); continue; }
    // 入れる枠：同じ人の切れた枠 → 未設定の枠 → 時間が切れた枠
    let idx = mine >= 0 ? mine : cur.slots.findIndex((s) => /未設定/.test(s.title));
    if (idx < 0) idx = cur.slots.findIndex((s) => !slotActive(s.time, nowClockMin));
    if (idx < 0) { log(`駅ちか 即ヒメ：3枠とも設定中のため ${w.name} は設定しません`); continue; }
    if (cmd === "plan") { console.log(`駅ちか 即ヒメ：${label} を${idx + 1}番目の枠に設定できます`); continue; }
    const seen = [];
    const onDialog = async (d) => {
      const m = d.message(); seen.push(m);
      try { if (m.startsWith(`${w.name}さんを即ヒメに設定しますか？`)) await d.accept(); else await d.dismiss(); } catch {}
    };
    page.on("dialog", onDialog);
    try {
      const res = page.waitForResponse((x) => /ajaxgirlinforegist/.test(x.url()), { timeout: 20000 }).catch(() => null);
      await page.locator(`#girls-list-box li.girls-cell[id="${girl.id}"]`).dragTo(page.locator(".sokuiku_set_box").nth(idx));
      const r = await res; await pause(page, 2500);
      const other = seen.filter((m) => !m.startsWith(`${w.name}さんを即ヒメに設定しますか？`));
      if (other.length) { log(`駅ちか 即ヒメ：${w.name} は設定しませんでした（駅ちかの表示：${other.join(" / ").replace(/\s+/g, " ").slice(0, 80)}）`); continue; }
      if (!r) { log(`駅ちか 即ヒメ：${w.name} の設定の応答がありません（画面で確認してください）`); process.exitCode = 1; continue; }
    } finally { page.off("dialog", onDialog); }
    await page.goto(URL, { waitUntil: "load" }); await pause(page, 2000);
    const after = await read();
    const s = after.slots.find((x) => x.who === w.name && slotActive(x.time, nowClockMin));
    log(`駅ちか 即ヒメ：${label} を${s ? `設定しました（${s.time}）` : "設定しようとしましたが、枠に出ていません（画面で確認してください）"}`);
    if (!s) process.exitCode = 1;
  }
}

async function main() {
  const cmd = process.argv[2] || "plan";
  if (!["plan", "run"].includes(cmd)) throw new Error("使い方：node src/now-status.mjs plan | run");
  const config = JSON.parse(readFileSync(join(HERE, "config.local.json"), "utf8"));
  const today = bizToday();
  const midnightMs = Date.parse(today + "T00:00:00+09:00");
  const nowMs = Date.now();
  const nowMin = Math.floor((nowMs - midnightMs) / 60000);
  const { schedule, roster } = await loadSource(config);
  const todays = collectShifts(schedule, displayNameMap(roster)).shifts.filter((s) => s.date === today);
  if (!todays.some((s) => s.start != null && nowMin >= s.start && nowMin < s.end)) { console.log("今すぐの欄：今出勤している人はいません"); return; }
  const { readBusy } = await import("./vacancy.mjs");
  let busy;
  try { busy = await readBusy(today); } catch (e) { log(`今すぐの欄：予約の空き状況を読めないため、何もしません（${e.message}）`); return; }
  const wins = soonWindows(withoutFull(freeWindows({ shifts: todays, busy, midnightMs, nowMs }), fullNames(today)), nowMin, WITHIN_MIN)
    .filter((w) => todays.some((s) => s.name === w.name && nowMin >= s.start && nowMin < s.end));
  if (!wins.length) { console.log("今すぐの欄：今すぐの空き（60分以上）がある人はいません"); return; }
  const { chromium } = await import("playwright");
  const b = await chromium.connectOverCDP(config.browserCdpUrl || "http://127.0.0.1:9333", { timeout: 5000 }).catch(() => null);
  if (!b) throw new Error("作業用ブラウザが開いていません（node src/browser.mjs で開いてください）");
  const page = await b.contexts()[0].newPage();
  const clock = new Date(nowMs + 9 * 3600e3);
  const nowClockMin = clock.getUTCHours() * 60 + clock.getUTCMinutes();
  try {
    try { await eslove(page, wins, cmd); } catch (e) { log(`エステラブ 今スグご案内：止まりました（${e.message.split("\n")[0]}）`); process.exitCode = 1; }
    try { await ekichika(page, wins, cmd, nowClockMin); } catch (e) { log(`駅ちか 即ヒメ：止まりました（${e.message.split("\n")[0]}）`); process.exitCode = 1; }
  } finally { await page.close().catch(() => {}); await b.close().catch(() => {}); }
}
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main().catch((e) => { log("今すぐの欄：止まりました：" + e.message); process.exitCode = 1; });
