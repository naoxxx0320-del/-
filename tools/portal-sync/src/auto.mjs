#!/usr/bin/env node
// 自動実行（Mac の launchd から1時間ごとに呼ばれる）。作業用ブラウザ（src/browser.mjs）が開いている前提。
// 最後に管理画面（Google。src/status.mjs）へ今日の状況を送る。
// 順番：⓪ログインの確認（切れていればキーチェーンの ID・パスワードで入り直す）①出勤の反映（出勤を入れる・時間を変えるだけ。取り消しはしない）②写メ日記の転載（駅ちか・リラクシィ）③空き時間の告知・ニュース ④上位表示
// どれかで止まっても次へ進む。ログインが切れているなど、オーナーの対応が必要なときは Mac の通知で知らせる。
// エステ魂：オーナーがエステ魂に電話で確認（2026-11-28）。ニュース・セラピストアピール・集客ワンクリックアピールの自動化は問題ない。
//   禁止されているのは、IP を変えて自分のお店に何度もアクセスし表示順位を上げること（このツールはしない）。
//   ニュースを止めるときは config.local.json の auto.estamaNews を false に。アピールは src/boost.mjs。
//   node src/auto.mjs          … すべて
//   node src/auto.mjs --dry    … 何も書き込まず、各段階の予定だけ表示
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync, mkdirSync, appendFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { newProblems, bizDay } from "./status.mjs";

const HERE = join(dirname(fileURLToPath(import.meta.url)), "..");
const OUT = join(HERE, "out");
const NODE = process.execPath;
const DRY = process.argv.includes("--dry");
const config = JSON.parse(readFileSync(join(HERE, "config.local.json"), "utf8"));
const auto = config.auto || {};
const SHIFT_SITES = auto.shiftSites || ["ekichika", "esthe-ranking", "esban", "estama", "eslove", "rx"];
// 休業中（店舗移転など。2026-12-17 オーナーの指示）：config.local.json の auto.paused を true にすると、
// 集客の自動投稿（写メ日記の転載・告知・今すぐ枠・リアルタイム集客・割引・求人・ニュース・上位表示）を止める。ログイン・出勤の反映・サイトの組み立て直しは続ける
// auto.pausedUntil（YYYY-MM-DD）があれば、その日を過ぎた営業日（朝6時切り替え）から自動で再開する（2026-12-20：1/2 まで休業、1/3 から再開）
const PAUSED = auto.paused === true && !(typeof auto.pausedUntil === "string" && bizDay(Date.now()).date > auto.pausedUntil);
const NEWS_SITES = auto.newsSites || ["ekichika", "esban", "eslove", "esthe-ranking", ...(auto.estamaNews === false ? [] : ["estama"])];

const log = (s) => { console.log(s); mkdirSync(OUT, { recursive: true, mode: 0o700 }); appendFileSync(join(OUT, "auto-log.txt"), `${new Date().toISOString()} ${s}\n`); };
function notify(msg) {
  if (process.platform !== "darwin") return;
  const safe = msg.replace(/["\\]/g, "").slice(0, 180);
  spawnSync("/usr/bin/osascript", ["-e", `display notification "${safe}" with title "掲載サイトの自動更新" sound name "Glass"`]);
}
function run(args, { timeoutMs = 15 * 60e3 } = {}) {
  const r = spawnSync(NODE, args, { cwd: HERE, encoding: "utf8", timeout: timeoutMs });
  const out = `${r.stdout || ""}${r.stderr || ""}`.trim();
  return { ok: r.status === 0, out };
}
const needsLogin = (s) => /ログインしていません|作業用ブラウザが開いていません|ロボット判定/.test(s);

async function main() {
  log(`---- 自動実行${DRY ? "（予定の表示だけ）" : ""} ----`);
  const problems = [];
  // ⓪ ログインの確認（駅ちか・全国メンズエステランキング・エステ魂。切れていればキーチェーンの ID・パスワードでログインし直す）
  if (!DRY) {
    const al = run(["src/autologin.mjs"], { timeoutMs: 5 * 60e3 });
    for (const l of al.out.split("\n").filter((x) => /：/.test(x))) log(`ログイン ${l}`);
    if (!al.ok) problems.push("ログインが切れているサイトがあります（自動でログインし直せませんでした）");
  }
  // ① 出勤の反映
  for (const site of SHIFT_SITES) {
    const d = run(["src/cli.mjs", "diff", site]);
    const line = (d.out.match(/■ .*変更点 \d+件/) || [d.out.split("\n").pop()])[0];
    log(`出勤 ${site}：${line}`);
    if (!d.ok) { problems.push(`${site} の出勤を読めません`); if (needsLogin(d.out)) problems.push(`${site} にログインが必要です`); continue; }
    if (DRY || /変更点 0件/.test(d.out)) continue;
    const a = run(["src/cli.mjs", "apply", site, "--yes"]); // 取り消し（削除系）は番号指定がないため実行されない
    log(`出勤 ${site}：${(a.out.match(/すべて反映.*|一致しなかったもの.*|止まりました.*/) || ["（結果なし）"])[0]}`);
    if (!a.ok) problems.push(`${site} の出勤の反映で止まりました`);
    if (/取り消す（要確認）/.test(d.out)) problems.push(`${site} に取り消し候補の出勤があります（手で確認してください）`);
  }
  if (PAUSED) log("休業中のため、集客の自動投稿（写メ日記の転載・告知・今すぐ枠・リアルタイム集客・割引・求人・ニュース・上位表示）は止めています（config.local.json の auto.paused）");
  else {
    // ② 写メ日記の転載
    const dp = run(["src/diary-post.mjs", DRY ? "plan" : "run"]);
    log(`写メ日記：${dp.out.split("\n").filter(Boolean).slice(-2).join(" / ")}`);
    if (!dp.ok) problems.push("写メ日記の転載で止まりました");
    // ②' 写メ日記の転載（リラクシィ：本人のアカウントへ）
    const rx = run(["src/rx-post.mjs", DRY ? "plan" : "run"]);
    log(`リラクシィ：${rx.out.split("\n").filter(Boolean).slice(-2).join(" / ")}`);
    if (!rx.ok) { problems.push("リラクシィへの転載で止まりました"); if (/ログインしていません/.test(rx.out)) problems.push("リラクシィに店舗アカウントでログインしてください"); }
    // ②-店舗 リラクシィの店舗アカウントで「本日の出勤」（1日1回・10時以降）
    const rs = run(["src/rx-shop-daily.mjs", DRY ? "plan" : "run"]);
    log(rs.out.split("\n").filter(Boolean).slice(-1)[0] || "リラクシィ 店舗の本日の出勤：（結果なし）");
    if (!rs.ok) problems.push("リラクシィ店舗アカウントの本日の出勤で止まりました");
    // ②'' 写メ日記の転載（エステ魂の写メNote：魂セラピストの本人として）
    const en = run(["src/estama-note.mjs", DRY ? "plan" : "run"]);
    log(`写メNote：${en.out.split("\n").filter(Boolean).slice(-2).join(" / ")}`);
    if (!en.ok) problems.push("エステ魂の写メNoteへの転載で止まりました");
    // ③ 空き時間の告知（11時・15時・19時の回だけ。ニュースの件数に数える）
    const va = run(["src/vacancy.mjs", DRY ? "plan" : "run"]);
    log(`空き時間の告知：${va.out.split("\n").filter(Boolean).slice(-1)[0] || ""}`);
    if (!va.ok) problems.push("空き時間の告知で止まりました");
    // ③'' エステ魂の即セラ（出勤中で、すぐに空きがある人だけオン。1時間で自動でオフになるので毎時入れ直す）
    const so = run(["src/estama-soku.mjs", DRY ? "plan" : "run"], { timeoutMs: 10 * 60e3 });
    log(so.out.split("\n").filter(Boolean).slice(-1)[0] || "即セラ：（結果なし）");
    if (!so.ok) problems.push("エステ魂の即セラで止まりました");
    // ③''' エステ魂のご案内状況（出勤中は「◎今すぐご案内可」。毎時37分にも launchd から動く）
    const gn = run(["src/estama-gonow.mjs", DRY ? "plan" : "run"], { timeoutMs: 5 * 60e3 });
    log(gn.out.split("\n").filter(Boolean).slice(-1)[0] || "ご案内状況：（結果なし）");
    if (!gn.ok) problems.push("エステ魂のご案内状況で止まりました");
    // ③-今すぐ 今すぐの欄（エステラブ「今スグご案内」60分・駅ちか「即ヒメ」45分。出勤中で今すぐ60分以上空いている人）
    const ns = run(["src/now-status.mjs", DRY ? "plan" : "run"], { timeoutMs: 8 * 60e3 });
    for (const l of ns.out.split("\n").filter((x) => /^(エステラブ|駅ちか|今すぐの欄)/.test(x)).slice(-4)) log(l);
    if (!ns.ok) problems.push("今すぐの欄（エステラブ・駅ちか）で止まりました");
    // ③-リアルタイム エステ魂リアルタイム集客：新しい空きが出たら出す（毎時37分にも launchd から動く。11・15・19時の告知で出した空きは出さない）
    const rw = run(["src/estama-realtime-watch.mjs", DRY ? "plan" : "run"], { timeoutMs: 5 * 60e3 });
    log(rw.out.split("\n").filter(Boolean).slice(-1)[0] || "リアルタイム集客（新しい空き）：（結果なし）");
    if (!rw.ok) problems.push("エステ魂のリアルタイム集客（新しい空き）で止まりました");
    // ③-クーポン 本日限定に差し替えた【早割】を、翌営業日の最初の回で元に戻す（src/estama-coupon-swap.mjs）
    if (!DRY) {
      const cs = run(["src/estama-coupon-swap.mjs", "auto"], { timeoutMs: 5 * 60e3 });
      log(cs.out.split("\n").filter(Boolean).slice(-1)[0] || "エステ魂 クーポン：（結果なし）");
      if (!cs.ok) problems.push("エステ魂のクーポン（早割）を元に戻せませんでした");
    }
    // ③-割引 オーナー代行：夕方（17〜19時）の最初の回で、今夜の空きが多ければ本日限定 4,000円OFF を出す（src/promo.mjs。2026-12-09 オーナーの指示）
    const pr = run(["src/promo.mjs", DRY ? "plan" : "run"], { timeoutMs: 25 * 60e3 });
    for (const l of pr.out.split("\n").filter((x) => /^本日限定の割引|^  /.test(x)).slice(0, 8)) log(l);
    if (!pr.ok) problems.push("本日限定の割引（自動）で止まったところがあります");
    // ③-求人 エステ魂リアルタイム求人（1日1回・13時以降。2026-12-04 オーナーの指示）
    const jr = run(["src/estama-job-realtime.mjs", DRY ? "plan" : "run"], { timeoutMs: 5 * 60e3 });
    log(jr.out.split("\n").filter(Boolean).slice(-1)[0] || "エステ魂 リアルタイム求人：（結果なし）");
    if (!jr.ok) problems.push("エステ魂のリアルタイム求人で止まりました");
    // ③' ニュース
    for (const site of NEWS_SITES) {
      const n = run(["src/news.mjs", DRY ? "plan" : "run", "--site", site]);
      log(`ニュース ${site}：${n.out.split("\n").filter((l) => /：今日|止まりました/.test(l)).slice(-1)[0] || n.out.split("\n").pop()}`);
      if (!n.ok || /止まりました/.test(n.out)) { problems.push(`${site} のニュースで止まりました`); if (needsLogin(site === "estama" ? n.out : n.out.split("\n").filter((l) => !/エステ魂/.test(l)).join("\n"))) problems.push(`${site} にログインが必要です`); } // 転載のためにエステ魂を読む行は、ほかのサイトのログイン切れに数えない
    }
    // ④ 上位表示
    const bo = run(["src/boost.mjs", DRY ? "plan" : "run"]);
    log(`上位表示：${bo.out.split("\n").filter(Boolean).pop() || ""}`);
    if (!bo.ok) problems.push("上位表示で止まりました");
  }
  // ④' 自社サイトの組み立て直し（GitHub の定時実行が間引かれるため、毎時ここから呼び出す）
  if (!DRY) {
    const sr = run(["src/site-refresh.mjs"], { timeoutMs: 60e3 });
    log(sr.out.split("\n").filter(Boolean).pop() || "サイトの組み立て直し：（結果なし）");
    if (!sr.ok) problems.push("自社サイトの組み立て直しを呼び出せませんでした");
  }
  // ⑤ 週の集客レポート（月曜9時以降に1回。Mac の中にページを作って通知する）
  if (!DRY) {
    const rp = run(["src/report.mjs", "auto"], { timeoutMs: 10 * 60e3 });
    if (/作りました|止まりました/.test(rp.out)) log(rp.out.split("\n").filter(Boolean).pop());
    if (!rp.ok) problems.push("週のレポートで止まりました");
  }

  if (problems.length) {
    const uniq = [...new Set(problems)];
    log(`要確認：${uniq.join("／")}`);
    // Mac の通知は、今日まだ知らせていないものだけ（同じ内容を毎時くり返さない）。全部は管理画面で見られる
    if (!DRY) {
      const file = join(OUT, "notify-state.json");
      let st = {}; try { st = JSON.parse(readFileSync(file, "utf8")); } catch {}
      const fresh = newProblems(uniq, st, bizDay(Date.now()).date);
      writeFileSync(file, JSON.stringify(st));
      if (fresh.length) notify(fresh.slice(0, 3).join("／"));
    }
  } else log("すべて終わりました");
  // ⑥ 管理画面（Google）に今日の状況を送る（スマホでも見られる。送り先が未設定なら何もしない）
  if (!DRY) {
    const st = run(["src/status.mjs", "send"], { timeoutMs: 90e3 });
    const line = st.out.split("\n").filter(Boolean).pop() || "管理画面：（結果なし）";
    if (!/^管理画面：送りました/.test(line)) log(line);
  }
}
main().catch((e) => { log("自動実行：止まりました：" + e.message); notify("自動実行が止まりました：" + e.message); process.exitCode = 1; });
