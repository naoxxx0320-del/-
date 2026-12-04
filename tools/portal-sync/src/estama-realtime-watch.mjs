#!/usr/bin/env node
// エステ魂「リアルタイム集客」：新しい空きが出たら出す（30分ごと。毎時7分の auto.mjs と、37分の half-hour.mjs から呼ぶ）
// 2026-12-03 オーナーの指示「空きが出るたびに出す」。
//   node src/estama-realtime-watch.mjs plan   … 今の空きと、出すかどうか・文章を表示するだけ
//   node src/estama-realtime-watch.mjs run    … 新しい空きがあれば出す
// 新しい空き＝今日まだ出していない空き（同じ人で時間が重なる空きは、出したものと同じ扱い）。
// 出しすぎない：前の投稿から60分あける・1日6回まで（config.local.json の auto.estamaRealtimeMax / auto.estamaRealtimeGapMin で変更可）。
// 空き＝本日の出勤−予約（予約管理の公開の空き状況。予約管理の○✖の✖も含む）−準備時間。満了・一時停止の印の人は出さない。
// 空き状況を読めないときは出さない（読めない＝空き、とはしない）。止めるときは auto.estamaRealtime を false に。
// 記録：out/estama-realtime-state.json（11・15・19時の空き時間の告知で出した分もここに入る）、out/vacancy-log.txt
import { readFileSync, writeFileSync, mkdirSync, appendFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { loadSource, displayNameMap } from "./source.mjs";
import { collectShifts, bizToday } from "./shifts.mjs";
import { allowedFor } from "./news/compose.mjs";
import { freeWindows, vacancyPost, prepOf } from "./news/vacancy.mjs";
import { realtimeText, postEstamaRealtime, realtimeDue, recordRealtime, RT_DEFAULTS } from "./estama-realtime.mjs";
import { blockedNames, withoutFull } from "./full-today.mjs";
import { readBusy } from "./vacancy.mjs";

const HERE = join(dirname(fileURLToPath(import.meta.url)), "..");
const REPO = join(HERE, "..", "..");
const OUT = join(HERE, "out");
export const RT_STATE = join(OUT, "estama-realtime-state.json");

const log = (s) => { console.log(s); mkdirSync(OUT, { recursive: true, mode: 0o700 }); appendFileSync(join(OUT, "vacancy-log.txt"), `${new Date().toISOString()} ${s}\n`); };
const readJSON = (p, fb) => { try { return JSON.parse(readFileSync(p, "utf8")); } catch { return fb; } };

/** 今日の記録（営業日ごと。7日より前は消す） */
export function rtDay(state, today) {
  state.days ||= {};
  for (const d of Object.keys(state.days)) if (d < new Date(Date.parse(today) - 7 * 86400e3).toISOString().slice(0, 10)) delete state.days[d];
  return (state.days[today] ||= { count: 0, lastAt: 0, windows: [] });
}
export const loadRtState = () => readJSON(RT_STATE, { days: {} });
export const saveRtState = (s) => { mkdirSync(OUT, { recursive: true, mode: 0o700 }); writeFileSync(RT_STATE, JSON.stringify(s, null, 1)); };

async function main() {
  const cmd = process.argv[2] || "plan";
  if (!["plan", "run"].includes(cmd)) throw new Error("使い方：node src/estama-realtime-watch.mjs plan | run");
  const config = JSON.parse(readFileSync(join(HERE, "config.local.json"), "utf8"));
  const auto = config.auto || {};
  if (auto.estamaRealtime === false) { console.log("リアルタイム集客（新しい空き）：止めてあります（auto.estamaRealtime）"); return; }
  const today = bizToday();
  const midnightMs = Date.parse(today + "T00:00:00+09:00");
  const nowMs = Date.now();
  const nowMin = Math.floor((nowMs - midnightMs) / 60000);

  const { schedule, roster } = await loadSource(config);
  const todays = (await import("./full-today.mjs")).applyArrivals(collectShifts(schedule, displayNameMap(roster)).shifts.filter((s) => s.date === today), today); // 「出勤した」の印（出勤表より早く着いた人）
  let busy;
  try { busy = await readBusy(today); } catch (e) { log(`リアルタイム集客（新しい空き）：予約の空き状況を読めないため、出しません（${e.message}）`); process.exitCode = 1; return; }
  const windows = withoutFull(freeWindows({ shifts: todays, busy, midnightMs, nowMs, prepMin: prepOf(config) }), blockedNames(today));

  const state = loadRtState();
  const day = rtDay(state, today);
  const chk = realtimeDue({ windows, day, nowMs, maxPerDay: Number(auto.estamaRealtimeMax) || RT_DEFAULTS.maxPerDay, gapMin: Number(auto.estamaRealtimeGapMin) || RT_DEFAULTS.gapMin });
  if (!chk.due) { console.log(`リアルタイム集客（新しい空き）：出しません（${chk.why}）`); return; }

  const offers = readJSON(join(REPO, "data", "offers.json"), { items: [] }).items || [];
  const hayawari = offers.find((o) => o.id === "hayawari" && (!o.since || o.since <= today) && (!o.until || today <= o.until)) || null;
  const post = vacancyPost({ today, windows, nowMin, hayawari });
  const rt = realtimeText(post);
  const allow = allowedFor("estama", rt);
  if (!allow.ok) { log(`リアルタイム集客（新しい空き）：出しません（${allow.reason}）`); return; }
  if (cmd === "plan") {
    console.log(`新しい空き：${chk.fresh.map((w) => `${w.name} ${w.start / 60 | 0}:${String(w.start % 60).padStart(2, "0")}〜`).join("・")}（今日 ${day.count}回目まで出した）`);
    console.log(`\n■ エステ魂 リアルタイム集客\n  題名：${rt.title}\n${rt.body.split("\n").map((l) => "    " + l).join("\n")}`);
    return;
  }

  const { chromium } = await import("playwright");
  const b = await chromium.connectOverCDP(config.browserCdpUrl || "http://127.0.0.1:9333", { timeout: 5000 }).catch(() => null);
  if (!b) { log("リアルタイム集客（新しい空き）：作業用ブラウザが開いていません"); process.exitCode = 1; return; }
  const page = await b.contexts()[0].newPage();
  try {
    const r = await postEstamaRealtime(page, rt);
    if (r.ok) { recordRealtime(day, windows, nowMs); saveRtState(state); }
    log(`リアルタイム集客（新しい空き）：${r.already ? "同じ題名がすでに表示中です" : r.ok ? "投稿し、表示中のメッセージで確認しました" : "投稿の操作はしましたが、表示中のメッセージで確認できません"}：${rt.title}`);
    if (!r.ok) process.exitCode = 1;
  } catch (e) { log(`リアルタイム集客（新しい空き）：止まりました（${e.message.split("\n")[0]}）`); process.exitCode = 1; }
  finally { await page.close().catch(() => {}); await b.close().catch(() => {}); }
}
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main().catch((e) => { log("リアルタイム集客（新しい空き）：止まりました：" + e.message); process.exitCode = 1; });
