#!/usr/bin/env node
// 自社サイトの組み立て直し（GitHub Actions の「Deploy to GitHub Pages」）を、Mac の毎時の自動実行から呼び出す。
// GitHub の定時実行（15分ごと）は大きく間引かれ、1日に数回しか動かないことがあるため（2026-11-29 確認）。
// 出勤表・只今の案内状況・写メ日記（02）・割引の期限・本日満了の印などが、遅くとも1時間ごとにサイトへ反映されるようにする。
//   node src/site-refresh.mjs        … 組み立て直しを1回呼び出す
// 鍵：Mac のキーチェーン「portal-sync-github」に、GitHub の細かい権限のトークン（このリポジトリの Actions：読み書き だけ）を保存しておく。
//   security add-generic-password -U -s portal-sync-github -a github -w
//   トークンは表示・記録しない。保存されていなければ何もせず、その旨だけ出す（自動実行は止めない）。
import { spawnSync } from "node:child_process";

const REPO = "naoxxx0320-del/-";
const WORKFLOW = "deploy.yml";

function token() {
  const r = spawnSync("/usr/bin/security", ["find-generic-password", "-s", "portal-sync-github", "-w"], { encoding: "utf8" });
  return r.status === 0 ? r.stdout.replace(/\n$/, "") : null;
}

/** 本日満了の印（src/full-today.mjs）を「YYYY-MM-DD|名前,名前」で渡す（サイトでその人を「満員」と表示するため）。一時停止は渡さない */
async function fullInput() {
  try {
    const { marks } = await import("./full-today.mjs");
    const { bizToday } = await import("./shifts.mjs");
    const d = bizToday();
    return `${d}|${marks(d).full.join(",")}`;
  } catch { return ""; }
}

/** 本日限定の割引（src/promo.mjs が出したとき）を「YYYY-MM-DD|4000」で渡す（サイトの割引ページに載せるため）。出していなければ空 */
async function promoInput() {
  try {
    const { siteInput, STATE } = await import("./promo.mjs");
    const { bizToday } = await import("./shifts.mjs");
    const { readFileSync } = await import("node:fs");
    return siteInput(JSON.parse(readFileSync(STATE, "utf8")), bizToday());
  } catch { return ""; }
}

async function main() {
  const t = process.platform === "darwin" ? token() : null;
  if (!t) { console.log("サイトの組み立て直し：GitHub のトークンが未設定のため呼び出していません（キーチェーン「portal-sync-github」）"); return; }
  const res = await fetch(`https://api.github.com/repos/${REPO}/actions/workflows/${WORKFLOW}/dispatches`, {
    method: "POST",
    headers: { Authorization: `Bearer ${t}`, Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28", "User-Agent": "portal-sync" },
    body: JSON.stringify({ ref: "main", inputs: { full_today: await fullInput(), promo_today: await promoInput() } }),
    signal: AbortSignal.timeout(20000),
  });
  if (res.status === 204) console.log("サイトの組み立て直し：呼び出しました");
  else { console.log(`サイトの組み立て直し：呼び出せませんでした（HTTP ${res.status}。トークンの期限・権限を確かめてください）`); process.exitCode = 1; }
}
main().catch((e) => { console.log("サイトの組み立て直し：止まりました：" + e.message); process.exitCode = 1; });
