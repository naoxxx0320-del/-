#!/usr/bin/env node
// 管理画面（Google）の準備。合言葉や URL をチャットや画面に出さずに設定するための道具。
//   node src/status-setup.mjs token  … 合言葉を新しく作ってキーチェーン「portal-status-gas」に保存し、クリップボードに入れる
//                                      （Apps Script の「スクリプト プロパティ」STATUS_TOKEN に貼り付ける。画面には出さない）
//   node src/status-setup.mjs url    … クリップボードの「受け取り用」URL（…/exec）を config.local.json の statusUrl に入れる
import { readFileSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { URL_RE } from "./status.mjs";

const HERE = join(dirname(fileURLToPath(import.meta.url)), "..");
const CONFIG = join(HERE, "config.local.json");

const cmd = process.argv[2];
if (process.platform !== "darwin") throw new Error("Mac で実行してください");
if (cmd === "token") {
  const t = randomBytes(24).toString("hex");
  const k = spawnSync("/usr/bin/security", ["add-generic-password", "-U", "-s", "portal-status-gas", "-a", "status", "-w", t], { encoding: "utf8" });
  if (k.status !== 0) throw new Error("キーチェーンに保存できませんでした");
  const c = spawnSync("/usr/bin/pbcopy", [], { input: t });
  if (c.status !== 0) throw new Error("クリップボードに入れられませんでした");
  console.log("合言葉を作ってキーチェーン「portal-status-gas」に保存し、クリップボードに入れました（表示はしません）。");
  console.log("Apps Script の「プロジェクトの設定」→「スクリプト プロパティ」に、名前 STATUS_TOKEN・値に貼り付け、で保存してください。");
} else if (cmd === "url") {
  const p = spawnSync("/usr/bin/pbpaste", [], { encoding: "utf8" });
  const url = String(p.stdout || "").trim();
  if (!URL_RE.test(url)) throw new Error("クリップボードに Apps Script の URL（https://script.google.com/macros/s/…/exec）がありません。「受け取り用」のウェブアプリの URL をコピーしてから、もう一度実行してください");
  const raw = readFileSync(CONFIG, "utf8");
  const config = JSON.parse(raw);
  if (config.statusUrl === url) { console.log("同じ URL がすでに入っています"); process.exit(0); }
  // 元の書き方を崩さないよう、最初の { の直後に1行足す（すでにあれば置き換える）
  const next = "statusUrl" in config
    ? raw.replace(/"statusUrl"\s*:\s*"[^"]*"/, `"statusUrl": ${JSON.stringify(url)}`)
    : raw.replace(/^\{\s*\n/, (m) => `${m}  "statusUrl": ${JSON.stringify(url)},\n`);
  JSON.parse(next);
  writeFileSync(CONFIG, next);
  console.log("受け取り用の URL を config.local.json に入れました。node src/status.mjs send で送れるか確かめられます。");
} else {
  console.log("使い方：node src/status-setup.mjs token | url");
  process.exitCode = 1;
}
