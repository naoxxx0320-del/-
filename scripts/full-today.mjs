#!/usr/bin/env node
// サイトの組み立て直しのときに「本日満了」の印を data/full-today.json と public/full-today.json に入れる（失敗してもビルドは止めない）。
//   ・Mac から呼ばれたとき：環境変数 FULL_TODAY="YYYY-MM-DD|名前,名前"（空の名前は「印なし」）をそのまま使う
//   ・GitHub の定時実行など印が渡らないとき：公開中のサイトの /full-today.json を読み、同じ営業日ならそのまま引き継ぐ
// 印はその営業日（朝6時まで）だけ有効。お客様の情報は含まない（セラピストの表示名だけ）。
import { writeFileSync } from "node:fs";

const SITE = process.env.SITE_ORIGIN || "https://aroma-daiamond.com";
const bizToday = (nowMs = Date.now()) => new Date(nowMs + 3 * 3600e3).toISOString().slice(0, 10); // 日本時間 −6時間

export function parseInput(s) {
  const m = String(s || "").trim().match(/^(\d{4}-\d{2}-\d{2})\|(.*)$/);
  if (!m) return null;
  const names = m[2].split(",").map((x) => x.trim()).filter((x) => x && x.length <= 20);
  return { date: m[1], names };
}

async function main() {
  const today = bizToday();
  let mark = parseInput(process.env.FULL_TODAY);
  let from = "Mac から";
  if (!mark) {
    from = "公開中のサイトから";
    try {
      const r = await fetch(`${SITE}/full-today.json?t=${Date.now()}`, { signal: AbortSignal.timeout(15000) });
      const j = r.ok ? await r.json() : null;
      mark = j && typeof j.date === "string" && Array.isArray(j.names) ? { date: j.date, names: j.names.filter((x) => typeof x === "string" && x.length <= 20) } : null;
    } catch { mark = null; }
  }
  if (!mark || mark.date !== today) { mark = { date: today, names: [] }; from += "（今日の印なし）"; }
  const body = JSON.stringify({ _comment: "本日満了の印（Mac の full-today から）。その営業日だけ有効。", ...mark }, null, 2) + "\n";
  writeFileSync("data/full-today.json", body);
  writeFileSync("public/full-today.json", body);
  console.log(`本日満了の印：${from}　${mark.date} ${mark.names.join("・") || "なし"}`);
}
if (process.argv[1] && import.meta.url === `file://${process.argv[1]}`) main().catch((e) => { console.log("本日満了の印：読めませんでした（" + e.message + "）。印なしで続けます"); });
