#!/usr/bin/env node
// エステ魂のクーポン（3枚まで）のうち【早割】を、その営業日だけの「本日限定」クーポンに一時的に差し替え、翌営業日に自動で戻す。
// （オーナーの指示：本日限定の割引をエステ魂のクーポン欄にも出す。2026-12-05・12-07）
//   node src/estama-coupon-swap.mjs swap <文章.json>   … 【早割】の題名・内容を控えてから書き換える。JSON：{ "title": "...", "body": "..." }
//   node src/estama-coupon-swap.mjs restore            … 控えた題名・内容に戻す
//   node src/estama-coupon-swap.mjs auto               … 控えがあり、差し替えた営業日を過ぎていれば戻す（毎時の auto.mjs から）
// 題名と内容だけを書き換える（使えるコース・提示条件は早割と同じ「全コース・予約時」のまま）。保存後に一覧で確かめる。
// 守ること：欄やボタンが見つからなければ保存せずに止める／隠し項目は読まない
import { readFileSync, writeFileSync, existsSync, unlinkSync, mkdirSync, appendFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { bizToday } from "./shifts.mjs";

const HERE = join(dirname(fileURLToPath(import.meta.url)), "..");
const OUT = join(HERE, "out");
const BACKUP = join(OUT, "coupon-swap-backup.json");
const log = (s) => { console.log(s); mkdirSync(OUT, { recursive: true, mode: 0o700 }); appendFileSync(join(OUT, "boost-log.txt"), `${new Date().toISOString()} エステ魂 クーポンの差し替え：${s}\n`); };

/** 戻す時か：控えがあり、差し替えた営業日より後 */
export const restoreDue = (backup, today) => !!backup && !!backup.day && backup.day < today;

async function main() {
  const [cmd, file] = process.argv.slice(2);
  if (!["swap", "restore", "auto"].includes(cmd)) throw new Error("使い方：swap <文章.json> | restore | auto");
  const backup = existsSync(BACKUP) ? JSON.parse(readFileSync(BACKUP, "utf8")) : null;
  if (cmd === "auto" && !restoreDue(backup, bizToday())) { console.log(backup ? `エステ魂 クーポン：本日限定に差し替え中（${backup.day}）` : "エステ魂 クーポン：差し替えなし"); return; }
  if (cmd === "restore" && !backup) { log("戻すものはありません"); return; }
  if (cmd === "swap" && backup) throw new Error(`すでに差し替え中です（${backup.day}）。先に restore してください`);
  const config = JSON.parse(readFileSync(join(HERE, "config.local.json"), "utf8"));
  const { chromium } = await import("playwright");
  const b = await chromium.connectOverCDP(config.browserCdpUrl || "http://127.0.0.1:9333", { timeout: 10000 });
  const page = await b.contexts()[0].newPage();
  page.on("dialog", (d) => { log("確認画面：" + d.message()); d.dismiss().catch(() => {}); });
  const listText = async () => { await page.goto("https://estama.jp/admin/coupon/", { waitUntil: "load" }); await page.waitForTimeout(2500); if (/login/.test(page.url())) throw new Error("エステ魂にログインしていません"); return page.evaluate(() => document.body.innerText); };
  const save = async (title, body) => {
    const t = page.locator("input[name=title]"), c = page.locator("textarea[name=body]"), btn = page.locator("a.send-post[data-post=coupon_edit]");
    if ((await t.count()) !== 1 || (await c.count()) !== 1 || (await btn.count()) !== 1) throw new Error("クーポンの欄・保存ボタンが見つかりません。保存せずに止めました");
    await t.fill(title); await c.fill(body);
    const res = page.waitForResponse((r) => r.url().includes("/admin_post/coupon_edit"), { timeout: 30000 }).catch(() => null);
    await btn.click(); await res; await page.waitForTimeout(3000);
    const err = await page.evaluate(() => [...document.querySelectorAll(".vali_error, .all_vali li")].map((e) => e.textContent.trim()).filter(Boolean).join(" / "));
    if (err) throw new Error("エステ魂が受け付けませんでした：" + err);
  };
  try {
    if (cmd === "swap") {
      const next = JSON.parse(readFileSync(file, "utf8"));
      if (!next.title || !next.body) throw new Error("文章の JSON に title と body が必要です");
      await listText();
      const hrefs = await page.$$eval("a[href*='/admin/coupon_edit/']", (as) => as.map((a) => a.getAttribute("href")));
      let href = null;
      for (const h of hrefs) {
        await page.goto("https://estama.jp" + h, { waitUntil: "load" }); await page.waitForTimeout(1500);
        if ((await page.locator("input[name=title]").inputValue().catch(() => "")).startsWith("【早割】")) { href = h; break; }
      }
      if (!href) throw new Error("【早割】のクーポンが見つかりません。書き換えずに止めました");
      const saved = { day: bizToday(), href, title: await page.locator("input[name=title]").inputValue(), body: await page.locator("textarea[name=body]").inputValue(), swappedTitle: next.title };
      mkdirSync(OUT, { recursive: true, mode: 0o700 }); writeFileSync(BACKUP, JSON.stringify(saved));
      await save(next.title, next.body);
      log((await listText()).includes(next.title) ? `差し替えました：${saved.title} → ${next.title}（翌営業日の最初の自動実行で戻します）` : "保存しましたが一覧で確認できません");
    } else {
      await page.goto("https://estama.jp" + backup.href, { waitUntil: "load" }); await page.waitForTimeout(2000);
      const cur = await page.locator("input[name=title]").inputValue().catch(() => "");
      if (backup.swappedTitle && cur !== backup.swappedTitle) throw new Error(`差し替えたクーポン（${backup.swappedTitle}）が見つかりません（今：${cur || "なし"}）。戻さずに止めました`);
      await save(backup.title, backup.body);
      if ((await listText()).includes(backup.title)) { unlinkSync(BACKUP); log(`元に戻しました：${backup.title}`); } else log("戻しましたが一覧で確認できません");
    }
  } finally { await page.close().catch(() => {}); await b.close().catch(() => {}); }
}
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main().catch((e) => { log("止まりました：" + e.message); process.exitCode = 1; });
