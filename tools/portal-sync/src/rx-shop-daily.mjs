#!/usr/bin/env node
// リラクシィの店舗アカウント（@aromadiamond）で、毎日1回「本日の出勤」を投稿する（オーナーの依頼 2026-12-01）
//   node src/rx-shop-daily.mjs plan   … 文章を表示するだけ
//   node src/rx-shop-daily.mjs run    … 投稿する（その日まだ出していなくて、10時を過ぎていて、出勤がある日だけ）
// 退勤まで2時間を切ったら、その日は出さない（もうご案内できる時間が少ないため）。
// 文章は出勤表どおり（名前と時間）。写真は本日出勤のうち、出勤の早い人の写真（規約に合うと目視で選んだものだけ）。
// 記録：out/rx-shop-daily-state.json、out/rx-shop-daily-log.txt
import { readFileSync, writeFileSync, mkdirSync, appendFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { loadSource, displayNameMap } from "./source.mjs";
import { collectShifts, bizToday } from "./shifts.mjs";
import { dayLabel, timeLabel } from "./news/compose.mjs";
import { pickPhotoName, photoFile } from "./news/photos.mjs";

const HERE = join(dirname(fileURLToPath(import.meta.url)), "..");
const REPO = join(HERE, "..", "..");
const OUT = join(HERE, "out");
const STATE = join(OUT, "rx-shop-daily-state.json");
export const FROM_MIN = 10 * 60;
const log = (s) => { console.log(s); mkdirSync(OUT, { recursive: true, mode: 0o700 }); appendFileSync(join(OUT, "rx-shop-daily-log.txt"), `${new Date().toISOString()} ${s}\n`); };

/** 本日の出勤の文章（出勤の早い順。同じ人は1行） */
export function dailyText(today, shifts) {
  const list = [...shifts].filter((s) => s.start != null && s.end != null).sort((a, b) => a.start - b.start || a.name.localeCompare(b.name, "ja"));
  const seen = new Set(), lines = [];
  for (const s of list) { if (seen.has(s.name)) continue; seen.add(s.name); lines.push(`${s.name}　${timeLabel(s.start)}〜${timeLabel(s.end)}`); }
  if (!lines.length) return null;
  return [`【本日の出勤】${dayLabel(today)}`, "", ...lines, "", "ご予約お待ちしております🌸"].join("\n");
}

/** 出すかどうか：10時を過ぎていて、最後の人の退勤まで2時間以上あって、出勤があって、今日まだ出していない */
export function due({ nowMin, shifts, done }) {
  if (done) return false;
  const ends = shifts.filter((s) => s.end != null).map((s) => s.end);
  return nowMin >= FROM_MIN && ends.length > 0 && nowMin <= Math.max(...ends) - 120;
}

async function main() {
  const cmd = process.argv[2] || "plan";
  if (!["plan", "run"].includes(cmd)) throw new Error("使い方：node src/rx-shop-daily.mjs plan | run");
  const config = JSON.parse(readFileSync(join(HERE, "config.local.json"), "utf8"));
  const today = bizToday();
  const nowMin = Math.floor((Date.now() - Date.parse(today + "T00:00:00+09:00")) / 60000);
  const { schedule, roster } = await loadSource(config);
  const todays = collectShifts(schedule, displayNameMap(roster)).shifts.filter((s) => s.date === today);
  const text = dailyText(today, todays);
  let state = {}; try { state = JSON.parse(readFileSync(STATE, "utf8")); } catch {}
  const done = state.date === today && state.done;
  if (cmd === "plan") { console.log(`リラクシィ 店舗の本日の出勤：${done ? "今日は出しました" : due({ nowMin, shifts: todays, done }) ? "今出せます" : "今は出しません"}\n${text || "（本日の出勤なし）"}`); return; }
  if (!text || !due({ nowMin, shifts: todays, done })) { console.log("リラクシィ 店舗の本日の出勤：今は出しません"); return; }
  const photoDir = config.photoDir || join(REPO, "..", "photos");
  const name = pickPhotoName({ type: "daily" }, todays, 0);
  const file = name ? photoFile(name, photoDir) : null;
  const { SHOP, whoAmI, postAsRelaxi } = await import("./rx-post.mjs");
  const { chromium } = await import("playwright");
  const b = await chromium.connectOverCDP(config.browserCdpUrl || "http://127.0.0.1:9333", { timeout: 5000 }).catch(() => null);
  if (!b) throw new Error("作業用ブラウザが開いていません（node src/browser.mjs で開いてください）");
  const ctx = b.contexts()[0];
  const page = await ctx.newPage();
  try {
    await page.goto("https://rx-sns.jp/", { waitUntil: "load" }).catch(() => {}); await page.waitForTimeout(2500);
    const me = await whoAmI(page).catch(() => null);
    if (me !== SHOP) { log(`リラクシィ 店舗の本日の出勤：店舗アカウントでログインしていないため出しません（今は ${me ? "@" + me : "ログインなし"}）`); process.exitCode = 1; return; }
    const r = await postAsRelaxi(ctx, page, { handle: SHOP, post: text, files: file ? [file] : [] });
    log(`リラクシィ 店舗の本日の出勤（@${SHOP}）：${r.ok ? (r.already ? "同じ内容がすでにあります" : "投稿し、店舗のページで確認しました") : "投稿の操作はしましたが、店舗のページで確認できません"}：${text.split("\n").filter(Boolean).slice(1, -1).join("・")}［${file ? `写真：${name}` : "写真なし"}］`);
    if (r.ok) { mkdirSync(OUT, { recursive: true, mode: 0o700 }); writeFileSync(STATE, JSON.stringify({ date: today, done: true })); }
    else process.exitCode = 1;
  } finally { await page.close().catch(() => {}); await b.close().catch(() => {}); }
}
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main().catch((e) => { log("リラクシィ 店舗の本日の出勤：止まりました：" + e.message); process.exitCode = 1; });
