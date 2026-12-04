#!/usr/bin/env node
// エステ魂「ご案内状況」（1日24回・朝6時に戻る）：出勤中のセラピストがいる間、30分ごとに「◎今すぐご案内可」で表示する（オーナーの依頼 2026-11-30）
//   node src/estama-gonow.mjs plan  … 誰をどの状況にするか表示するだけ
//   node src/estama-gonow.mjs run   … セラピストごとの状況を保存し、「◎今すぐご案内可」で表示する（1回使う）
// セラピストごとの状況（2026-12-02 オーナーの指示書で変更。以前は「出勤中はいつも今すぐ」）：
//   出勤中で今から15分以内に60分以上の空きが始まる＝今すぐ／次の空きが30分以内＝30分以内／60分以内＝1時間以内／
//   それより先に空きがある＝ご予約受付中／残りに空きがない・満了の印＝完売／一時停止の印＝TEL確認／出勤前＝ご予約受付中／退勤後＝受付終了。
// お店全体の表示ボタン：今すぐの人がいれば「◎今すぐご案内可」、いなくて1時間以内に空く人がいれば「〇多少空きあり」、どちらもなければ押さない（回数を使わない）。
// 予約の空き状況を読めないときは押さない（空きも完売も決めつけない）。
// 呼び出し：毎時7分の自動実行（auto.mjs）と、毎時37分の launchd（jp.aromadiamond.portal-gonow）。前回から25分たっていなければ使わない。
import { readFileSync, writeFileSync, mkdirSync, appendFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { loadSource, displayNameMap } from "./source.mjs";
import { collectShifts, bizToday } from "./shifts.mjs";
import { marks } from "./full-today.mjs";
import { nextWindow, prepOf } from "./news/vacancy.mjs";

const HERE = join(dirname(fileURLToPath(import.meta.url)), "..");
const OUT = join(HERE, "out");
const STATE = join(OUT, "estama-gonow-state.json");
const log = (s) => { console.log(s); mkdirSync(OUT, { recursive: true, mode: 0o700 }); appendFileSync(join(OUT, "estama-gonow-log.txt"), `${new Date().toISOString()} ${s}\n`); };
const readJSON = (p, fb) => { try { return JSON.parse(readFileSync(p, "utf8")); } catch { return fb; } };
export const STATUS = { now: "1", in30: "2", in60: "3", later: "7", before: "7", after: "9", full: "4", paused: "8" }; // 今すぐ・30分以内・1時間以内・ご予約受付中・受付終了・完売・TEL確認
export const LABEL = { now: "今すぐ", in30: "30分以内", in60: "1時間以内", later: "ご予約受付中", before: "ご予約受付中", after: "受付終了", full: "完売", paused: "TEL確認" };

/** 出勤中の人の細かい状況（通信しない）：now / in30 / in60 / later / full */
export function workingState({ shift, busy, midnightMs, nowMs, prepMin = 0 }) {
  const nowMin = (nowMs - midnightMs) / 60000;
  const w = nextWindow({ shift, busy, midnightMs, nowMs, prepMin });
  if (!w) return "full";
  const wait = w.start - nowMin;
  return wait <= 15 ? "now" : wait <= 30 ? "in30" : wait <= 60 ? "in60" : "later";
}
/** お店全体で押すボタン（data-type）。押さないときは null */
export const shopButton = (phases) => phases.includes("now") ? "1" : phases.some((p) => p === "in30" || p === "in60") ? "2" : null;
export const MIN_GAP_MIN = 25;

/** 出勤の状況：出勤中（start〜end）＝now、出勤前＝before、退勤後＝after、出勤なし＝null */
export function phaseOf(shift, nowMin) {
  if (!shift || shift.start == null || shift.end == null) return null;
  if (nowMin < shift.start) return "before";
  if (nowMin < shift.end) return "now";
  return "after";
}

async function main() {
  const cmd = process.argv[2] || "plan";
  if (!["plan", "run"].includes(cmd)) throw new Error("使い方：node src/estama-gonow.mjs plan | run");
  const config = JSON.parse(readFileSync(join(HERE, "config.local.json"), "utf8"));
  const today = bizToday();
  const midnightMs = Date.parse(today + "T00:00:00+09:00");
  const nowMin = Math.floor((Date.now() - midnightMs) / 60000);
  const { schedule, roster } = await loadSource(config);
  const todays = (await import("./full-today.mjs")).applyArrivals(collectShifts(schedule, displayNameMap(roster)).shifts.filter((s) => s.date === today), today); // 「出勤した」の印（出勤表より早く着いた人）
  const working = todays.filter((s) => phaseOf(s, nowMin) === "now");
  if (!working.length) { console.log("ご案内状況：今出勤している人はいません"); return; }
  const state = readJSON(STATE, {});
  if (cmd === "run" && state.lastAt && Date.now() - state.lastAt < MIN_GAP_MIN * 60e3) { console.log("ご案内状況：前回から30分たっていないため、次の回にします"); return; }
  // 予約の空き状況（読めないときは押さない：空きも完売も決めつけない）
  const { readBusy } = await import("./vacancy.mjs");
  let busy;
  try { busy = await readBusy(today); } catch (e) { log(`ご案内状況：予約の空き状況を読めないため、押しません（${e.message}）`); return; }
  const { chromium } = await import("playwright");
  const b = await chromium.connectOverCDP(config.browserCdpUrl || "http://127.0.0.1:9333", { timeout: 5000 }).catch(() => null);
  if (!b) throw new Error("作業用ブラウザが開いていません（node src/browser.mjs で開いてください）");
  const page = await b.contexts()[0].newPage();
  const seen = [];
  page.on("dialog", async (d) => { seen.push(d.message()); try { if (/表示|保存|よろしい|消費/.test(d.message())) await d.accept(); else await d.dismiss(); } catch {} });
  try {
    await page.goto("https://estama.jp/admin/go_now/", { waitUntil: "load" }); await page.waitForTimeout(2500);
    if (/login/.test(page.url())) throw new Error("エステ魂にログインしていません");
    const remain = async () => Number(((await page.evaluate(() => document.body.innerText)).match(/本日の残り回数\s*(\d+)\s*回/) || [])[1]);
    const before = await remain();
    if (!Number.isFinite(before)) throw new Error("ご案内状況の残り回数を読めません。押さずに止めました");
    // 表の各行：名前と、状況の選択欄（current_work[cast][ID][current_work_status]）
    const rows = await page.evaluate(() => [...document.querySelectorAll("select[name^='current_work[cast]']")].map((s) => {
      let r = s; for (let i = 0; i < 8 && r.parentElement && !/\d{1,2}:\d{2}/.test(r.innerText || ""); i++) r = r.parentElement;
      const name = ((r.innerText || "").split("\n").map((x) => x.trim()).find((x) => x && !/\d{1,2}:\d{2}|ご案内状況|未設定/.test(x)) || "");
      return { sel: s.getAttribute("name"), name, value: s.value };
    }));
    const mk = marks(today);
    const prepMin = prepOf(config);
    const plan = rows.map((r) => {
      const sh = todays.find((s) => s.name === r.name);
      let ph = phaseOf(sh, nowMin);
      if (ph && ph !== "after" && mk.full.includes(r.name)) ph = "full";
      else if (ph && ph !== "after" && mk.paused.includes(r.name)) ph = "paused";
      else if (ph === "now") ph = workingState({ shift: sh, busy, midnightMs, nowMs: Date.now(), prepMin });
      return { ...r, phase: ph, want: ph ? STATUS[ph] : null };
    });
    const label = LABEL;
    const head = `ご案内状況：残り ${before}回／${plan.map((r) => `${r.name}=${r.phase ? label[r.phase] : "出勤表になし（触らない）"}`).join("・")}`;
    const BTN = { "1": "「◎今すぐご案内可」", "2": "「〇多少空きあり」" };
    if (cmd === "plan") { const t = shopButton(plan.map((r) => r.phase)); console.log(`${head} … ${t ? `${BTN[t]}で表示できます` : "今は押しません"}`); return; }
    if (before <= 0) { log(`${head} … 今日の回数を使い切っています`); return; }
    const type = shopButton(plan.map((r) => r.phase));
    if (!type) { log(`${head} … 今すぐ・1時間以内に案内できる人がいないため押しません`); return; }
    // STEP1：セラピストごとの状況を選ぶ。STEP2：表の下の「◎今すぐご案内可」で表示 を押すと、選んだ状況もいっしょに送られる（1回使う）。
    // 「ご案内状況を保存する」は回数を使い切ったときだけ出るボタンなので使わない（2026-12-01 画面の作りを確認）。
    for (const r of plan) if (r.want && r.value !== r.want) await page.locator(`select[name='${r.sel}']`).selectOption(r.want);
    const btn = page.locator(`#ShopWaitSettingForm a.send-shop_wait_status[data-type='${type}']`).first();
    if (!(await btn.count()) || !(await btn.isVisible())) throw new Error("表の下の「◎今すぐご案内可」で表示 が見つかりません。押さずに止めました");
    const bres = page.waitForResponse((x) => x.request().method() === "POST" && /\/admin\/go_now\/post_shop_wait\//.test(x.url()), { timeout: 20000 }).catch(() => null);
    await btn.click(); const resp = await bres; await page.waitForTimeout(3000);
    const answer = resp ? await resp.json().catch(() => null) : null;
    if (answer && answer[0] !== "OK") seen.push(`エステ魂の返事：${answer[0]}${answer.text ? " " + answer.text : ""}`);
    await page.reload({ waitUntil: "load" }); await page.waitForTimeout(2500);
    const after = await remain();
    const ok = Number.isFinite(after) && after < before;
    if (ok) { state.lastAt = Date.now(); mkdirSync(OUT, { recursive: true, mode: 0o700 }); writeFileSync(STATE, JSON.stringify(state, null, 1)); }
    log(`${head} … ${ok ? `${BTN[type]}で表示しました` : "押しましたが残り回数が減っていません（画面で確認してください）"}（残り ${before} → ${after}）${seen.length ? `［${seen.join(" / ")}］` : ""}`);
    if (!ok) process.exitCode = 1;
  } finally { await page.close().catch(() => {}); await b.close().catch(() => {}); }
}
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main().catch((e) => { log("ご案内状況：止まりました：" + e.message); process.exitCode = 1; });
