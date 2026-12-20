#!/usr/bin/env node
// 毎時37分の自動実行（launchd：jp.aromadiamond.portal-gonow）。毎時7分の auto.mjs の間に、「今すぐ」系だけを動かす。
//   ① エステ魂のご案内状況（src/estama-gonow.mjs）② エステラブ今スグご案内・駅ちか即ヒメ（src/now-status.mjs）
//   ③ エステ魂リアルタイム集客：新しい空きが出たら出す（src/estama-realtime-watch.mjs）
// 1時間おきだと、19:30開始の人の空きを20:07まで拾えないため（2026-12-02 オーナーの指示書）。
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = join(dirname(fileURLToPath(import.meta.url)), "..");
// ⓪ エステ魂のログインが切れていたら入り直す（src/autologin.mjs。キーチェーン「portal-sync-estama」が無ければ何もしない）
// 休業中（config.local.json の auto.paused）は「今すぐ」系を動かさない（2026-12-17 オーナーの指示：店舗移転中）
let paused = false;
try {
  const a = JSON.parse(readFileSync(join(HERE, "config.local.json"), "utf8")).auto || {};
  const today = new Date(Date.now() + 3 * 3600e3).toISOString().slice(0, 10); // 営業日（日本時間 −6時間）
  paused = a.paused === true && !(typeof a.pausedUntil === "string" && today > a.pausedUntil); // pausedUntil を過ぎたら自動で再開
} catch {}
if (paused) console.log(`${new Date().toISOString()} 休業中のため「今すぐ」系は止めています（config.local.json の auto.paused）`);
for (const args of paused ? [] : [["src/autologin.mjs", "--site", "estama"], ["src/estama-gonow.mjs", "run"], ["src/now-status.mjs", "run"], ["src/estama-realtime-watch.mjs", "run"]]) {
  const r = spawnSync(process.execPath, args, { cwd: HERE, encoding: "utf8", timeout: 8 * 60e3 });
  const out = `${r.stdout || ""}${r.stderr || ""}`.trim().split("\n").filter(Boolean).slice(-3).join("\n");
  console.log(`${new Date().toISOString()} ${args[0]}：${out || "（結果なし）"}`);
  if (r.status !== 0) process.exitCode = 1;
}
