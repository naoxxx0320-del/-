#!/usr/bin/env node
// サイトの組み立て直しのときに「本日満了」の印を data/full-today.json と public/full-today.json に入れる（失敗してもビルドは止めない）。
//   ・Mac から呼ばれたとき：環境変数 FULL_TODAY="YYYY-MM-DD|名前,名前"（空の名前は「印なし」）をそのまま使う
//   ・GitHub の定時実行など印が渡らないとき：公開中のサイトの /full-today.json を読み、同じ営業日ならそのまま引き継ぐ
//   ・どちらの場合も、予約管理の管理画面の ○✖ で「残りの枠が全部✖（満了）」の人を足す（公開の空き状況 API の full。読めなければ足さない）
// 印はその営業日（朝6時まで）だけ有効。お客様の情報は含まない（セラピストの表示名だけ）。
import { readFileSync, writeFileSync } from "node:fs";

const SITE = process.env.SITE_ORIGIN || "https://aroma-daiamond.com";
const bizToday = (nowMs = Date.now()) => new Date(nowMs + 3 * 3600e3).toISOString().slice(0, 10); // 日本時間 −6時間

export function parseInput(s) {
  const m = String(s || "").trim().match(/^(\d{4}-\d{2}-\d{2})\|(.*)$/);
  if (!m) return null;
  const names = m[2].split(",").map((x) => x.trim()).filter((x) => x && x.length <= 20);
  return { date: m[1], names };
}

/** "2026-12-02" → "2026/12/2"（予約管理の日付の形） */
export const slashDate = (iso) => { const [y, m, d] = iso.split("-").map(Number); return `${y}/${m}/${d}`; };
/** 公開の空き状況の応答から、満了の人の名前（セラピストの名前だけ）を取り出す。形が違えば [] */
export function gasFullNames(j) {
  return j && j.ok === true && Array.isArray(j.full) ? j.full.filter((x) => typeof x === "string" && x && x.length <= 20) : [];
}
/** 公開中の /full-today.json から引き継ぐ印。Mac の手動の印（manual）だけを引き継ぐ
 *  （予約管理の○✖の満了は毎回読み直す。引き継ぐと、○に戻しても「満員」が残るため）。manual の無い古い形は names を使う */
export function carryOver(j) {
  if (!j || typeof j.date !== "string") return null;
  const list = Array.isArray(j.manual) ? j.manual : Array.isArray(j.names) ? j.names : null;
  return list ? { date: j.date, names: list.filter((x) => typeof x === "string" && x.length <= 20) } : null;
}
/** 印に名前を足す（重複なし） */
export const mergeNames = (a, b) => [...new Set([...(a || []), ...(b || [])])];

async function readGasFull(today) {
  const cfg = JSON.parse(readFileSync("data/reserve-config.json", "utf8"));
  const api = String(cfg.apiV2 || "").trim();
  if (!api) return [];
  const r = await fetch(`${api}?action=availability&date=${encodeURIComponent(slashDate(today))}`, { redirect: "follow", signal: AbortSignal.timeout(20000) });
  return r.ok ? gasFullNames(JSON.parse(await r.text())) : [];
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
      mark = carryOver(j);
    } catch { mark = null; }
  }
  if (!mark || mark.date !== today) { mark = { date: today, names: [] }; from += "（今日の印なし）"; }
  let gas = [];
  try {
    gas = await readGasFull(today);
    if (gas.length) from += `＋予約管理の○✖（${gas.join("・")}）`;
  } catch (e) { from += `（予約管理の○✖は読めませんでした：${e.message}）`; }
  const out = { _comment: "本日満了の印（Mac の full-today ＋ 予約管理の○✖）。その営業日だけ有効。names＝サイトで「満員」にする人、manual＝Mac の手動の印", date: mark.date, names: mergeNames(mark.names, gas), manual: mark.names };
  const body = JSON.stringify(out, null, 2) + "\n";
  writeFileSync("data/full-today.json", body);
  writeFileSync("public/full-today.json", body);
  console.log(`本日満了の印：${from}　${out.date} ${out.names.join("・") || "なし"}`);
}
if (process.argv[1] && import.meta.url === `file://${process.argv[1]}`) main().catch((e) => { console.log("本日満了の印：読めませんでした（" + e.message + "）。印なしで続けます"); });
