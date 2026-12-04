#!/usr/bin/env node
// エステ魂「即セラ」（魂セラピスト）：出勤中で、すぐに空きがある人だけ毎時オンにする（オーナーの依頼 2026-11-30）
//   node src/estama-soku.mjs plan   … 誰をオンにするか表示するだけ
//   node src/estama-soku.mjs run    … オンにする（即セラは1時間で自動でオフになるので、毎時の自動実行で入れ直す）
// 対象：魂セラピストが「利用中」の人のうち、本日出勤で、今から60分以内に始められる60分以上の空きがある人
//   （空き＝出勤表 − 予約の公開の空き状況。読めないときはオンにしない。予約で埋まっている時間は「今すぐ」と誤解されるためオンにしない）。
// ひとこと呼びかけ（20字まで）は「本日20:40〜ご案内できます」の形で、空き状況から作る。
import { readFileSync, mkdirSync, appendFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { loadSource, displayNameMap } from "./source.mjs";
import { collectShifts, bizToday } from "./shifts.mjs";
import { freeWindows, prepOf } from "./news/vacancy.mjs";
import { timeLabel } from "./news/compose.mjs";
import { readBusy } from "./vacancy.mjs";
import { blockedNames, withoutFull } from "./full-today.mjs";

const HERE = join(dirname(fileURLToPath(import.meta.url)), "..");
const OUT = join(HERE, "out");
const log = (s) => { console.log(s); mkdirSync(OUT, { recursive: true, mode: 0o700 }); appendFileSync(join(OUT, "estama-soku-log.txt"), `${new Date().toISOString()} ${s}\n`); };

/** 今すぐの空き：60分以上の空きのうち、今から within 分以内に始まるもの（名前ごとに最初の1つ） */
export function soonWindows(windows, nowMin, within = 60) {
  const out = new Map();
  for (const w of windows) if (w.start <= nowMin + within && !out.has(w.name)) out.set(w.name, w);
  return [...out.values()];
}
/** ひとこと呼びかけ（20字まで） */
export const sokuMessage = (w) => `本日${timeLabel(w.start)}〜ご案内できます`.slice(0, 20);

async function main() {
  const cmd = process.argv[2] || "plan";
  if (!["plan", "run"].includes(cmd)) throw new Error("使い方：node src/estama-soku.mjs plan | run");
  const config = JSON.parse(readFileSync(join(HERE, "config.local.json"), "utf8"));
  const today = bizToday();
  const midnightMs = Date.parse(today + "T00:00:00+09:00");
  const nowMs = Date.now();
  const nowMin = Math.floor((nowMs - midnightMs) / 60000);
  const { schedule, roster } = await loadSource(config);
  const todays = (await import("./full-today.mjs")).applyArrivals(collectShifts(schedule, displayNameMap(roster)).shifts.filter((s) => s.date === today), today); // 「出勤した」の印（出勤表より早く着いた人）
  if (!todays.some((s) => s.start != null && nowMin >= s.start - 30 && nowMin < s.end)) { console.log("即セラ：今出勤している人はいません"); return; }
  let busy;
  try { busy = await readBusy(today); } catch (e) { log(`即セラ：予約の空き状況を読めないため、オンにしません（${e.message}）`); return; }
  const soon = soonWindows(withoutFull(freeWindows({ shifts: todays, busy, midnightMs, nowMs, prepMin: prepOf(config) }), blockedNames(today)), nowMin);
  if (!soon.length) { console.log("即セラ：今すぐの空き（60分以上）がある人はいません"); return; }
  const { chromium } = await import("playwright");
  const b = await chromium.connectOverCDP(config.browserCdpUrl || "http://127.0.0.1:9333", { timeout: 5000 }).catch(() => null);
  if (!b) throw new Error("作業用ブラウザが開いていません（node src/browser.mjs で開いてください）");
  const page = await b.contexts()[0].newPage();
  page.on("dialog", (d) => d.dismiss().catch(() => {}));
  try {
    await page.goto("https://estama.jp/admin/tamathera/therapist/", { waitUntil: "load" }); await page.waitForTimeout(2500);
    if (/login/.test(page.url())) throw new Error("エステ魂にログインしていません");
    const active = await page.evaluate(() => [...document.querySelectorAll("button.btn-proxy-login[data-cast-state='active']")].map((b) => b.getAttribute("data-cast-name")));
    for (const w of soon) {
      const msg = sokuMessage(w);
      if (!active.includes(w.name)) { console.log(`即セラ：${w.name}さんは魂セラピストが利用中ではないため、オンにできません`); continue; }
      if (cmd === "plan") { console.log(`即セラ：${w.name}さんをオンにできます（呼びかけ「${msg}」）`); continue; }
      try {
        await page.goto("https://estama.jp/admin/tamathera/therapist/", { waitUntil: "load" }); await page.waitForTimeout(2000);
        const btn = page.locator(`button.btn-proxy-login[data-cast-name='${w.name}'][data-cast-state='active']`);
        // 「本人の代わりにログイン」は新しいタブで開く。本人のログインが済んだら閉じる
        const [tab] = await Promise.all([page.context().waitForEvent("page", { timeout: 30000 }).catch(() => null), btn.click()]);
        if (tab) { await tab.waitForLoadState("load").catch(() => {}); await tab.waitForTimeout(2500); await tab.close().catch(() => {}); }
        await page.goto("https://estama.jp/tamathera/sokuthera/", { waitUntil: "load" }); await page.waitForTimeout(2500);
        const who = await page.evaluate(() => (document.body.innerText.match(/【([^】]+)】さんにログイン中/) || [])[1] || null);
        if (who !== w.name) throw new Error(`「${w.name}」として入れませんでした（今は ${who || "不明"}）`);
        await page.locator("#sokuthera-message").fill(msg);
        const isOn = await page.evaluate(() => /現在のステータス\s*ON/.test(document.body.innerText));
        const btn2 = page.locator(isOn ? "#sokuthera-update-btn" : "#sokuthera-start-btn");
        if ((await btn2.count()) !== 1 || !(await btn2.isVisible())) throw new Error(`「${isOn ? "コメントを更新する" : "即セラをONにする"}」が見つかりません`);
        const res = page.waitForResponse((r) => r.request().method() === "POST" && /sokuthera|soku/i.test(r.url()), { timeout: 20000 }).catch(() => null);
        await btn2.click();
        await res; await page.waitForTimeout(2500);
        await page.reload({ waitUntil: "load" }); await page.waitForTimeout(2000);
        const on = await page.evaluate(() => /現在のステータス\s*ON/.test(document.body.innerText));
        log(`即セラ：${w.name}さん（${timeLabel(w.start)}〜${timeLabel(w.end)}）を${on ? (isOn ? "オンのまま呼びかけを更新しました" : "オンにしました") : "オンにしようとしましたが、オンになっていません（画面で確認してください）"}（呼びかけ「${msg}」）`);
      } catch (e) { log(`即セラ：止まりました（${w.name}：${e.message}）`); process.exitCode = 1; }
    }
  } finally { await page.close().catch(() => {}); await b.close().catch(() => {}); }
}
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main().catch((e) => { log("即セラ：止まりました：" + e.message); process.exitCode = 1; });
