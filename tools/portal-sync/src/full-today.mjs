#!/usr/bin/env node
// 手動の印（オーナーの連絡で付ける。その営業日だけ有効。翌営業日の朝6時に自動で消える。予約管理（お客様の台帳）は変えない）
//   「満了」：予約で埋まった人。空き時間の告知・即セラ・今すぐの欄では出さず、エステ魂のご案内状況は「完売」にする。
//   「一時停止」：予約の確認中など、空きかどうか分からない人。空きは出さないが「完売」とも表示しない（ご案内状況は「TEL確認」）。
//   node src/full-today.mjs add さら       … 満了にする
//   node src/full-today.mjs remove さら    … 満了を外す
//   node src/full-today.mjs pause さら     … 一時停止にする
//   node src/full-today.mjs resume さら    … 一時停止を外す
//   node src/full-today.mjs arrive みか [19:05] … 出勤した（出勤表の開始より早く着いた）。その時刻から「今すぐ案内できる」として扱う（時刻を省くと今）
//   node src/full-today.mjs unarrive みか  … 出勤したの印を外す（出勤表どおりに戻す）
//   node src/full-today.mjs show           … 今日の印を表示する
// 営業日は朝6時で切り替わるので、翌1時までの出勤でも0時に外れない。次の営業日には持ち越さない。
// 満了の印を付け外ししたときは、自社サイトをすぐ組み立て直す（サイトでもその人を「満員」と表示。src/site-refresh.mjs）。
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { bizToday } from "./shifts.mjs";

const HERE = join(dirname(fileURLToPath(import.meta.url)), "..");
const OUT = join(HERE, "out");
const FILE = join(OUT, "full-today.json");

/** 今日（営業日）の印 { full:[名前], paused:[名前] } */
export function marks(today = bizToday(), file = FILE) {
  try {
    const j = JSON.parse(readFileSync(file, "utf8"));
    if (j.date !== today) return { full: [], paused: [], arrived: {} };
    return { full: Array.isArray(j.names) ? j.names : [], paused: Array.isArray(j.paused) ? j.paused : [], arrived: j.arrived && typeof j.arrived === "object" ? j.arrived : {} };
  } catch { return { full: [], paused: [], arrived: {} }; }
}
/** 「出勤した」の印がある人は、その時刻（営業日の0時からの分）から出勤中として扱う（出勤表の開始より早いときだけ） */
export function withArrivals(todays, arrived) {
  return (todays || []).map((s) => {
    const a = Number((arrived || {})[s.name]);
    return Number.isFinite(a) && s.start != null && a < s.start ? { ...s, start: a, arrivedEarly: true } : s;
  });
}
/** 今日の出勤に「出勤した」の印を当てる（ファイルから読む） */
export const applyArrivals = (todays, today = bizToday(), file = FILE) => withArrivals(todays, marks(today, file).arrived);
const bizNowMin = () => { const d = new Date(Date.now() + 9 * 3600e3); const h = d.getUTCHours(); return (h < 6 ? h + 24 : h) * 60 + d.getUTCMinutes(); };
/** 今日満了の人 */
export const fullNames = (today, file) => marks(today, file).full;
/** 今日、空きを出さない人（満了＋一時停止） */
export const blockedNames = (today, file) => { const m = marks(today, file); return [...new Set([...m.full, ...m.paused])]; };
/** 印の付いた人の空きを除く */
export const withoutFull = (windows, names) => windows.filter((w) => !names.includes(w.name));

function main() {
  const [cmd = "show", name] = process.argv.slice(2);
  const today = bizToday();
  const m = marks(today);
  const need = () => { if (!name) throw new Error("名前を指定してください（例：node src/full-today.mjs add さら）"); };
  if (cmd === "add") { need(); m.full = [...new Set([...m.full, name])]; m.paused = m.paused.filter((n) => n !== name); }
  else if (cmd === "remove") { need(); m.full = m.full.filter((n) => n !== name); }
  else if (cmd === "pause") { need(); if (!m.full.includes(name)) m.paused = [...new Set([...m.paused, name])]; }
  else if (cmd === "resume") { need(); m.paused = m.paused.filter((n) => n !== name); }
  else if (cmd === "arrive") {
    need();
    const t = process.argv[4], mm = t && t.match(/^(\d{1,2}):(\d{2})$/);
    let min = mm ? +mm[1] * 60 + +mm[2] : bizNowMin();
    if (mm && min < 6 * 60) min += 24 * 60; // 0〜5時は翌の時刻
    m.arrived = { ...m.arrived, [name]: min };
  } else if (cmd === "unarrive") { need(); const a = { ...m.arrived }; delete a[name]; m.arrived = a; }
  else if (cmd !== "show") throw new Error("使い方：node src/full-today.mjs add|remove|pause|resume|arrive|unarrive <名前> | show");
  if (cmd !== "show") { mkdirSync(OUT, { recursive: true, mode: 0o700 }); writeFileSync(FILE, JSON.stringify({ date: today, names: m.full, paused: m.paused, arrived: m.arrived })); }
  // 満了の印が変わったら、すぐにサイトを組み立て直す（サイトでその人を「満員」と表示する）
  if (cmd === "add" || cmd === "remove") {
    const r = spawnSync(process.execPath, [join(HERE, "src", "site-refresh.mjs")], { cwd: HERE, encoding: "utf8", timeout: 60e3 });
    console.log((r.stdout || "").trim() || "サイトの組み立て直し：（結果なし）");
  }
  const hm = (x) => `${Math.floor(x / 60) % 24}:${String(x % 60).padStart(2, "0")}`;
  const arr = Object.entries(m.arrived || {});
  console.log(`今日の印（${today}）：満了 ${m.full.length ? m.full.join("・") : "なし"}／一時停止 ${m.paused.length ? m.paused.join("・") : "なし"}／出勤した ${arr.length ? arr.map(([n, x]) => `${n} ${hm(x)}〜`).join("・") : "なし"}`);
}
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main();
