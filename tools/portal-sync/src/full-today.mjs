#!/usr/bin/env node
// 「本日満了」の印：予約管理の空き状況にまだ入っていない予約で埋まった人を、その日だけ「空きなし」として扱う（オーナーの連絡で付ける）。
//   node src/full-today.mjs add さら     … 今日（営業日）だけ、さらさんを満了にする
//   node src/full-today.mjs remove さら  … 印を外す
//   node src/full-today.mjs show         … 今日の印を表示する
// 効くところ：空き時間の告知・エステ魂の即セラ・今すぐの欄（エステラブ・駅ちか）では空きを出さない。
//   エステ魂のご案内状況では、出勤中でも「完売」にする。翌営業日（朝6時）には自動で消える。予約管理（お客様の台帳）は変えない。
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { bizToday } from "./shifts.mjs";

const HERE = join(dirname(fileURLToPath(import.meta.url)), "..");
const OUT = join(HERE, "out");
const FILE = join(OUT, "full-today.json");

/** 今日（営業日）満了の人の名前 */
export function fullNames(today = bizToday(), file = FILE) {
  try { const j = JSON.parse(readFileSync(file, "utf8")); return j.date === today && Array.isArray(j.names) ? j.names : []; } catch { return []; }
}
/** 満了の人の空きを除く */
export const withoutFull = (windows, names) => windows.filter((w) => !names.includes(w.name));

function main() {
  const [cmd = "show", name] = process.argv.slice(2);
  const today = bizToday();
  let names = fullNames(today);
  if (cmd === "add" || cmd === "remove") {
    if (!name) throw new Error("名前を指定してください（例：node src/full-today.mjs add さら）");
    names = cmd === "add" ? [...new Set([...names, name])] : names.filter((n) => n !== name);
    mkdirSync(OUT, { recursive: true, mode: 0o700 });
    writeFileSync(FILE, JSON.stringify({ date: today, names }));
  } else if (cmd !== "show") throw new Error("使い方：node src/full-today.mjs add|remove <名前> | show");
  console.log(`本日満了（${today}）：${names.length ? names.join("・") : "なし"}`);
}
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main();
