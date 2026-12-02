#!/usr/bin/env node
// 手動の印（オーナーの連絡で付ける。その営業日だけ有効。翌営業日の朝6時に自動で消える。予約管理（お客様の台帳）は変えない）
//   「満了」：予約で埋まった人。空き時間の告知・即セラ・今すぐの欄では出さず、エステ魂のご案内状況は「完売」にする。
//   「一時停止」：予約の確認中など、空きかどうか分からない人。空きは出さないが「完売」とも表示しない（ご案内状況は「TEL確認」）。
//   node src/full-today.mjs add さら       … 満了にする
//   node src/full-today.mjs remove さら    … 満了を外す
//   node src/full-today.mjs pause さら     … 一時停止にする
//   node src/full-today.mjs resume さら    … 一時停止を外す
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
    if (j.date !== today) return { full: [], paused: [] };
    return { full: Array.isArray(j.names) ? j.names : [], paused: Array.isArray(j.paused) ? j.paused : [] };
  } catch { return { full: [], paused: [] }; }
}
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
  else if (cmd !== "show") throw new Error("使い方：node src/full-today.mjs add|remove|pause|resume <名前> | show");
  if (cmd !== "show") { mkdirSync(OUT, { recursive: true, mode: 0o700 }); writeFileSync(FILE, JSON.stringify({ date: today, names: m.full, paused: m.paused })); }
  // 満了の印が変わったら、すぐにサイトを組み立て直す（サイトでその人を「満員」と表示する）
  if (cmd === "add" || cmd === "remove") {
    const r = spawnSync(process.execPath, [join(HERE, "src", "site-refresh.mjs")], { cwd: HERE, encoding: "utf8", timeout: 60e3 });
    console.log((r.stdout || "").trim() || "サイトの組み立て直し：（結果なし）");
  }
  console.log(`今日の印（${today}）：満了 ${m.full.length ? m.full.join("・") : "なし"}／一時停止 ${m.paused.length ? m.paused.join("・") : "なし"}`);
}
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main();
