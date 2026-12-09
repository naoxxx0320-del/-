#!/usr/bin/env node
// サイトの組み立て直しのときに、Mac の自動判断（tools/portal-sync/src/promo.mjs）で出した「本日限定」の割引を data/offers.json に足す（失敗してもビルドは止めない）。
//   ・Mac から呼ばれたとき：環境変数 PROMO_TODAY="YYYY-MM-DD|4000"
//   ・GitHub の定時実行など渡らないとき：公開中のサイトの /promo-today.json を読み、同じ営業日ならそのまま引き継ぐ
//   ・その営業日（朝6時まで）だけ。金額は 1,000〜4,000円（オーナーが任せた上限 4,000円。2026-12-09）
// 中身は 12/5・12/7・12/9 に手で出したものと同じ（本日のご来店限定・どなたでも・全コース・併用不可）。
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";

const SITE = process.env.SITE_ORIGIN || "https://aroma-daiamond.com";
const bizToday = (nowMs = Date.now()) => new Date(nowMs + 3 * 3600e3).toISOString().slice(0, 10); // 日本時間 −6時間
const WEEK = ["日", "月", "火", "水", "木", "金", "土"];
export const MAX_AMOUNT = 4000;

export function parsePromo(s) {
  const m = String(s || "").trim().match(/^(\d{4}-\d{2}-\d{2})\|(\d{3,5})$/);
  if (!m) return null;
  const amount = Number(m[2]);
  return amount >= 1000 && amount <= MAX_AMOUNT && amount % 500 === 0 ? { date: m[1], amount } : null;
}

/** 割引の元データに本日限定を足す（同じ日の本日限定がすでにあれば足さない） */
export function addPromo(offers, { date, amount }) {
  const items = [...((offers && offers.items) || [])];
  if (items.some((o) => /^honjitsu/.test(o.id || "") && o.since === date)) return { ...offers, items };
  const [, m, d] = date.split("-").map(Number);
  const w = WEEK[new Date(date + "T00:00:00Z").getUTCDay()];
  const item = {
    id: `honjitsu${String(m).padStart(2, "0")}${String(d).padStart(2, "0")}`,
    name: "本日限定クーポン",
    badge: `本日${m}/${d}限定`,
    amount,
    target: "どなたでも（ご予約時に「本日限定クーポン」とお伝えください）",
    courses: "全コース",
    since: date,
    until: date,
    note: `${m}月${d}日（${w}）のご来店限定です。ほかの割引との併用はできません。指名料・オプション・延長は対象外です。`,
    exampleCourse: "90分コース",
  };
  const at = items.findIndex((o) => !/^honjitsu|^japancup/.test(o.id || ""));
  items.splice(at < 0 ? items.length : at, 0, item);
  return { ...offers, items };
}

async function main() {
  const today = bizToday();
  let promo = parsePromo(process.env.PROMO_TODAY);
  let from = "Mac から";
  if (!promo) {
    from = "公開中のサイトから";
    try {
      const r = await fetch(`${SITE}/promo-today.json?t=${Date.now()}`, { signal: AbortSignal.timeout(15000) });
      const j = r.ok ? await r.json() : null;
      promo = j ? parsePromo(`${j.date}|${j.amount}`) : null;
    } catch { promo = null; }
  }
  mkdirSync("public", { recursive: true });
  if (!promo || promo.date !== today) {
    writeFileSync("public/promo-today.json", JSON.stringify({ date: today, amount: 0 }));
    console.log(`本日限定の割引：なし（${from}）`);
    return;
  }
  const offers = JSON.parse(readFileSync("data/offers.json", "utf8"));
  writeFileSync("data/offers.json", JSON.stringify(addPromo(offers, promo), null, 2) + "\n");
  writeFileSync("public/promo-today.json", JSON.stringify(promo));
  console.log(`本日限定の割引：${promo.date} ${promo.amount}円OFF を載せました（${from}）`);
}
if (process.argv[1] && import.meta.url === `file://${process.argv[1]}`) main().catch((e) => { console.log("本日限定の割引：止まりました：" + e.message); });
