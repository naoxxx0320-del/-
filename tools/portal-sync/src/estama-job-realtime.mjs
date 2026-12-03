#!/usr/bin/env node
// エステ魂「リアルタイム求人」：1日1回、セラピスト募集のメッセージを出す（2026-12-04 オーナーの指示：診断の改善・求人の無料機能を自動化。体験入店はなし）
//   node src/estama-job-realtime.mjs plan   … 今日出す文章と、出すかどうかを表示するだけ
//   node src/estama-job-realtime.mjs run    … 13時（営業日）を過ぎていて今日まだ出していなければ出す
// 文章は、エステ魂の求人基本情報と自社サイトの求人ページ（data/recruit-config.json）に載っている事実だけで作る。
// 金額（祝い金など）は媒体ごとの記載が食い違っている可能性があるため書かない。3つの文章を日替わりで使う。
// 止めるときは config.local.json の auto.estamaJobRealtime を false に。記録：out/estama-job-realtime.json、out/boost-log.txt
import { readFileSync, writeFileSync, mkdirSync, appendFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { postEstamaRealtime, RT_LIMITS } from "./estama-realtime.mjs";

const HERE = join(dirname(fileURLToPath(import.meta.url)), "..");
const OUT = join(HERE, "out");
const STATE = join(OUT, "estama-job-realtime.json");
const log = (s) => { console.log(s); mkdirSync(OUT, { recursive: true, mode: 0o700 }); appendFileSync(join(OUT, "boost-log.txt"), `${new Date().toISOString()} ${s}\n`); };
const readJSON = (p, fb) => { try { return JSON.parse(readFileSync(p, "utf8")); } catch { return fb; } };

export const JOB_MESSAGES = [
  {
    title: "【セラピスト募集】亀戸駅徒歩4分・個室待機",
    body: "亀戸のメンズエステ AROMA DIAMOND でセラピストを募集しています。\n個室待機で、エステ機器・Netflix・Wi-Fi完備。待機中の飲食費も支給します。\n指名料・オプション料金は全額バック、ノルマ・罰金はありません。\n未経験の方も歓迎です。まずはお気軽にLINEでご相談ください。",
  },
  {
    title: "【週1日からOK】日払い・掛け持ちOK",
    body: "シフトは週1日から相談できます。お給料は当日払い・週払い・月払いから選べます。\n他店との掛け持ちもOKです。\n亀戸駅北口から徒歩4分で、通勤の交通費も支給します。\nご応募・ご相談をお待ちしています。",
  },
  {
    title: "【未経験歓迎】研修でていねいにご案内",
    body: "メンズエステが初めての方も、研修でていねいにご案内します。\n1日の接客は3〜5人ほど、1回は90分前後が目安です。\n個室待機・飲食費支給で、待ち時間もゆったり過ごせます。\nノルマ・罰金・雑費の負担はありません。お気軽にご相談ください。",
  },
];
export const START_MIN = 13 * 60; // 営業日の13時以降に1回

/** 営業日（朝6時切り替え）と、その日の何番目の文章を使うか */
export function bizDay(nowMs = Date.now()) { return new Date(nowMs + 3 * 3600e3).toISOString().slice(0, 10); }
export function bizMin(nowMs = Date.now()) { const d = new Date(nowMs + 9 * 3600e3); const h = d.getUTCHours(); return (h < 6 ? h + 24 : h) * 60 + d.getUTCMinutes(); }
export function pickMessage(day) { const n = Math.floor(Date.parse(day + "T00:00:00Z") / 86400e3); return JOB_MESSAGES[n % JOB_MESSAGES.length]; }
export function jobDue({ day, nowMin, done }) { return !(done || []).includes(day) && nowMin >= START_MIN; }

async function main() {
  const cmd = process.argv[2] || "plan";
  if (!["plan", "run"].includes(cmd)) throw new Error("使い方：node src/estama-job-realtime.mjs plan | run");
  const config = JSON.parse(readFileSync(join(HERE, "config.local.json"), "utf8"));
  if ((config.auto || {}).estamaJobRealtime === false) { console.log("エステ魂 リアルタイム求人：止めてあります（auto.estamaJobRealtime）"); return; }
  const now = Date.now(), day = bizDay(now), st = readJSON(STATE, { done: [] });
  const msg = pickMessage(day);
  for (const [k, max] of [["title", RT_LIMITS.title], ["body", RT_LIMITS.body]]) if ([...msg[k]].length > max) throw new Error(`リアルタイム求人の${k}が${max}字を超えています`);
  const due = jobDue({ day, nowMin: bizMin(now), done: st.done });
  if (cmd === "plan") { console.log(`エステ魂 リアルタイム求人：${due ? "今出せます" : st.done.includes(day) ? "今日は出しました" : "13時以降に出します"}\n  題名：${msg.title}\n${msg.body.split("\n").map((l) => "    " + l).join("\n")}`); return; }
  if (!due) { console.log(`エステ魂 リアルタイム求人：${st.done.includes(day) ? "今日は出しました" : "13時以降に出します"}`); return; }
  const { chromium } = await import("playwright");
  const b = await chromium.connectOverCDP(config.browserCdpUrl || "http://127.0.0.1:9333", { timeout: 5000 }).catch(() => null);
  if (!b) { log("エステ魂 リアルタイム求人：作業用ブラウザが開いていません"); process.exitCode = 1; return; }
  const page = await b.contexts()[0].newPage();
  try {
    const r = await postEstamaRealtime(page, msg, { base: "/admin/job/realtime" });
    if (r.ok) { st.done = [...st.done, day].slice(-14); mkdirSync(OUT, { recursive: true, mode: 0o700 }); writeFileSync(STATE, JSON.stringify(st)); }
    log(`エステ魂 リアルタイム求人：${r.already ? "同じ題名がすでに表示中です" : r.ok ? "投稿し、表示中のメッセージで確認しました" : "投稿の操作はしましたが、表示中のメッセージで確認できません"}：${msg.title}`);
    if (!r.ok) process.exitCode = 1;
  } catch (e) { log(`エステ魂 リアルタイム求人：止まりました（${e.message.split("\n")[0]}）`); process.exitCode = 1; }
  finally { await page.close().catch(() => {}); await b.close().catch(() => {}); }
}
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main().catch((e) => { log("エステ魂 リアルタイム求人：止まりました：" + e.message); process.exitCode = 1; });
