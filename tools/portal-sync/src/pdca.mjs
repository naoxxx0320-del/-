#!/usr/bin/env node
// 毎日のPDCA（オーナーの指示 2026-12-09「絶対にPDCAを回して、またメンズエステで人気店になるための調査を毎日して」）。
// 毎朝 launchd（jp.aromadiamond.pdca・10:43）から動く。Mac の Claude Code（Claude アプリに入っているもの。ログイン済み）を使う。
//   node src/pdca.mjs metrics … 毎日の数字だけ集める（各サイトの順位・アクセス、予約の件数と埋まり具合、投稿・割引の記録）→ out/pdca/metrics.json
//   node src/pdca.mjs plan    … 使う Claude Code の場所と、指示文を表示するだけ（Claude は動かさない）
//   node src/pdca.mjs check   … Claude が自動で動けるか（ログイン・鍵）だけ確かめる
//   node src/pdca.mjs run     … 数字 → ① 調査（Claude：ウェブを読むだけ。書き込み・操作はできない）→ ② 振り返りと改善（Claude：ウェブは読めない）
// 調査と改善を分けるのは、ウェブのページに書かれた指示（なりすまし）が、投稿や操作に直接届かないようにするため。
// 任された範囲（docs/portal-sync/owner-mode.md）だけ実行し、それ以外は提案にする。報告は問題・相談があるときだけ Mac に通知。
// 出すもの：out/pdca/YYYY-MM-DD-調査.md・YYYY-MM-DD.md（振り返り）・plan.json（翌日の計画）。デスクトップの portal-sync/レポート/PDCA/ にも写す。
// 止めるときは config.local.json の auto.pdca を false に。
import { readFileSync, writeFileSync, mkdirSync, existsSync, readdirSync, copyFileSync, appendFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { homedir } from "node:os";
import { bizToday, dateRange } from "./shifts.mjs";

const HERE = join(dirname(fileURLToPath(import.meta.url)), "..");
const REPO = join(HERE, "..", "..");
const OUT = join(HERE, "out");
const DIR = join(OUT, "pdca");
const METRICS = join(DIR, "metrics.json");
const readJSON = (p, fb) => { try { return JSON.parse(readFileSync(p, "utf8")); } catch { return fb; } };
const log = (s) => { console.log(s); mkdirSync(DIR, { recursive: true, mode: 0o700 }); appendFileSync(join(DIR, "pdca-log.txt"), `${new Date().toISOString()} ${s}\n`); };

/** "2.1.335" のような版を比べる */
export const cmpVer = (a, b) => { const x = a.split(".").map(Number), y = b.split(".").map(Number); for (let i = 0; i < Math.max(x.length, y.length); i++) { const d = (x[i] || 0) - (y[i] || 0); if (d) return d; } return 0; };

/** Claude Code の場所：PATH の claude → Claude アプリに入っているもの（一番新しい版） */
export function findClaude(home = homedir()) {
  const w = spawnSync("/usr/bin/which", ["claude"], { encoding: "utf8" });
  if (w.status === 0 && w.stdout.trim()) return w.stdout.trim();
  const base = join(home, "Library", "Application Support", "Claude", "claude-code");
  if (!existsSync(base)) return null;
  const vers = readdirSync(base).filter((v) => /^\d+(\.\d+)*$/.test(v)).sort(cmpVer).reverse();
  for (const v of vers) for (const h of readdirSync(join(base, v))) {
    const bin = join(base, v, h, "claude.app", "Contents", "MacOS", "claude");
    if (existsSync(bin)) return bin;
  }
  return null;
}

/** 直近7日（今日は含めない） */
export const lastDays = (today, n = 7) => dateRange(new Date(Date.parse(today + "T00:00:00Z") - n * 86400e3).toISOString().slice(0, 10), n);

/** 日ごとの数字を、これまでの記録に足す（同じ日は新しい値で上書き。読めなかった値は前の値を残す） */
export function mergeDays(prev, add) {
  const out = { ...(prev || {}) };
  for (const [d, v] of Object.entries(add || {})) {
    const keep = { ...(out[d] || {}) };
    for (const [k, x] of Object.entries(v)) if (x != null) keep[k] = x;
    out[d] = keep;
  }
  return out;
}

async function metrics() {
  const config = readJSON(join(HERE, "config.local.json"), {});
  const today = bizToday();
  const days = lastDays(today); // 直近7日（今日は含めない）
  const { collectWeb, collectBookings, activity } = await import("./report.mjs");
  const { chromium } = await import("playwright");
  const b = await chromium.connectOverCDP(config.browserCdpUrl || "http://127.0.0.1:9333", { timeout: 10000 }).catch(() => null);
  if (!b) throw new Error("作業用ブラウザが開いていません（node src/browser.mjs で開いてください）");
  const page = await b.contexts()[0].newPage();
  page.on("dialog", (d) => d.dismiss().catch(() => {}));
  let web;
  try { web = await collectWeb(page, days); } finally { await page.close().catch(() => {}); await b.close().catch(() => {}); }
  const bk = await collectBookings(config, days);
  const promo = readJSON(join(OUT, "promo-state.json"), { days: {} }).days || {};
  const offers = readJSON(join(REPO, "data", "offers.json"), { items: [] }).items || [];
  const add = {};
  for (const d of days) {
    const acts = Object.fromEntries(activity([d]));
    const b0 = bk.book[d], s0 = bk.shiftMin[d];
    add[d] = {
      estamaAccess: Number.isFinite(web.estama[d]) ? web.estama[d] : null,
      ekichikaAccess: Number.isFinite(web.ekichika[d]) ? web.ekichika[d] : null,
      bookings: b0 ? b0.count : null,
      bookedMin: b0 ? Math.round(b0.minutes) : null,
      shiftMin: Number.isFinite(s0) ? s0 : null,
      occupancy: b0 && s0 ? Math.round((b0.minutes / s0) * 100) : null,
      newsPosts: Object.entries(acts).filter(([k]) => /^ニュース/.test(k)).reduce((t, [, n]) => t + n, 0),
      vacancyPosts: acts["空き時間の告知"] ?? null,
      boosts: (acts["駅ちか 一括上位表示"] || 0) + (acts["エステ魂 セラピストアピール"] || 0) + (acts["エステ魂 集客ワンクリックアピール"] || 0),
      promo: !!(promo[d] && promo[d].go) || offers.some((o) => /^honjitsu/.test(o.id || "") && o.since === d && o.until === d),
    };
  }
  const prev = readJSON(METRICS, { days: {}, rank: {} });
  const out = {
    updated: new Date().toISOString(),
    note: "各日の数字（読めなかったものは null）。estamaAccess＝エステ魂のアクセス、ekichikaAccess＝駅ちか女の子ページ（スマホ）、bookings＝予約台帳の件数、occupancy＝出勤時間のうち予約で埋まった割合(%)、promo＝本日限定の割引を出した日",
    days: mergeDays(prev.days, add),
    rank: { ...(prev.rank || {}), [today]: web.estamaRank ?? null }, // エステ魂のエリア順位（読んだ日の値。null は30位より下）
    esloveTaps: web.esloveTaps, rxFollowers: web.rx, errors: web.errors,
  };
  mkdirSync(DIR, { recursive: true, mode: 0o700 });
  writeFileSync(METRICS, JSON.stringify(out, null, 1));
  log(`数字：${days[0]}〜${days[6]} を記録しました${web.errors.length ? `（読めなかったもの：${web.errors.join("／")}）` : ""}`);
  return out;
}

const PROMPTS = join(HERE, "pdca");
const fill = (t, vars) => t.replace(/\{\{(\w+)\}\}/g, (_, k) => vars[k] ?? "");

/** 自動で動かすための Claude の鍵（「毎日のPDCAのClaudeを設定.command」でキーチェーン「portal-sync-claude」に保存）。表示・記録はしない */
function claudeToken() {
  if (process.platform !== "darwin") return null;
  const r = spawnSync("/usr/bin/security", ["find-generic-password", "-s", "portal-sync-claude", "-w"], { encoding: "utf8" });
  return r.status === 0 ? r.stdout.replace(/\n$/, "") : null;
}

function claude(bin, prompt, { tools, maxTurns, timeoutMs, addDirs = [] }) {
  const nodeDir = dirname(process.execPath);
  const token = claudeToken();
  const args = ["-p", prompt, ...(tools.length ? ["--allowedTools", tools.join(",")] : []), "--max-turns", String(maxTurns), "--output-format", "text", ...addDirs.flatMap((d) => ["--add-dir", d])];
  const r = spawnSync(bin, args, { cwd: REPO, encoding: "utf8", timeout: timeoutMs, maxBuffer: 20 * 1024 * 1024, env: { ...process.env, ...(token ? { CLAUDE_CODE_OAUTH_TOKEN: token } : {}), PATH: `${nodeDir}:/usr/bin:/bin:/usr/sbin:/sbin:${process.env.PATH || ""}` } });
  const err = [(r.stderr || "").trim(), r.status !== 0 ? (r.stdout || "").trim() : "", r.error ? String(r.error.code || r.error.message) : ""].filter(Boolean).join(" / ").replace(/sk-ant-[\w-]+/g, "（鍵）").slice(-500);
  return { ok: r.status === 0, out: (r.stdout || "").trim(), err, timedOut: !!(r.error && /ETIMEDOUT/.test(String(r.error.code))) };
}

function notify(msg) {
  if (process.platform !== "darwin") return;
  const safe = String(msg).replace(/["\\]/g, "").slice(0, 180);
  spawnSync("/usr/bin/osascript", ["-e", `display notification "${safe}" with title "毎日のPDCA" sound name "Glass"`]);
}

async function main() {
  const cmd = process.argv[2] || "plan";
  if (!["metrics", "plan", "run", "check"].includes(cmd)) throw new Error("使い方：node src/pdca.mjs metrics | plan | run | check");
  const config = readJSON(join(HERE, "config.local.json"), {});
  if (cmd === "metrics") { await metrics(); return; }
  const bin = findClaude();
  const today = bizToday();
  const vars = { TODAY: today, DIR, REPO, HERE };
  const research = fill(readFileSync(join(PROMPTS, "research.md"), "utf8"), vars);
  const act = fill(readFileSync(join(PROMPTS, "act.md"), "utf8"), vars);
  if (cmd === "check") { // Claude が自動で動けるかだけ確かめる（短い返事を1回だけ）
    if (!bin) { console.log("Claude Code：見つかりません"); process.exitCode = 1; return; }
    const r = claude(bin, "「OK」とだけ答えてください", { tools: [], maxTurns: 1, timeoutMs: 120e3 });
    console.log(r.ok ? `Claude Code：動きます（返事：${r.out.slice(0, 20)}）` : `Claude Code：動きません（${r.err.slice(0, 300)}）`);
    if (!r.ok) process.exitCode = 1;
    return;
  }
  if (cmd === "plan") { console.log(`Claude Code：${bin || "見つかりません"}\n\n■ ① 調査の指示\n${research}\n\n■ ② 振り返りと改善の指示\n${act}`); return; }
  if ((config.auto || {}).pdca === false) { console.log("毎日のPDCA：止めています（config.local.json の auto.pdca）"); return; }
  if (!bin) { log("毎日のPDCA：Claude Code が見つかりません"); notify("PDCA：Claude Code が見つかりません（Claude アプリを確認してください）"); process.exitCode = 1; return; }
  mkdirSync(DIR, { recursive: true, mode: 0o700 });
  const problems = [];
  try { await metrics(); } catch (e) { problems.push("数字を集められませんでした：" + e.message); log("数字：止まりました：" + e.message); }
  // ① 調査：ウェブを読むだけ（書き込み・コマンドは使えない）。結果はこの仕組みがファイルに書く
  const r1 = claude(bin, research, { tools: ["WebSearch", "WebFetch", "Read", "Glob", "Grep"], maxTurns: 60, timeoutMs: 40 * 60e3, addDirs: [DIR] });
  const rf = join(DIR, `${today}-調査.md`);
  if (r1.ok && r1.out) { writeFileSync(rf, r1.out + "\n"); log(`① 調査：書きました（${rf}）`); }
  else { problems.push(`調査で止まりました${r1.timedOut ? "（時間切れ）" : ""}`); log(`① 調査：止まりました ${r1.timedOut ? "時間切れ" : r1.err}`); }
  // ② 振り返りと改善：ウェブは読めない。任された範囲だけ実行し、ほかは提案。結果は Claude が DIR に書く
  const r2 = claude(bin, act, { tools: ["Read", "Glob", "Grep", "Write", "Edit", "Bash(node:*)", "Bash(pgrep:*)", "Bash(date:*)", "Bash(ls:*)"], maxTurns: 120, timeoutMs: 75 * 60e3, addDirs: [DIR, join(REPO, "..", "investigate"), join(REPO, "..", "photos")] });
  const report = join(DIR, `${today}.md`);
  for (const r of [r1, r2]) if (/Failed to authenticate|auth login|setup-token/.test(r.err + r.out)) problems.push("Claude のログインが切れています（デスクトップの portal-sync「毎日のPDCAのClaudeを設定.command」を開いてください）");
  if (!r2.ok) { problems.push(`振り返りと改善で止まりました${r2.timedOut ? "（時間切れ）" : ""}`); log(`② 振り返りと改善：止まりました ${r2.timedOut ? "時間切れ" : r2.err}`); }
  else log(`② 振り返りと改善：終わりました${existsSync(report) ? `（${report}）` : "（振り返りのファイルがありません）"}`);
  if (r2.ok && !existsSync(report)) problems.push("振り返りのファイルができていません");
  // デスクトップの レポート/PDCA/ に写す
  const desk = join(config.reportDir || join(REPO, "..", "レポート"), "PDCA");
  try { mkdirSync(desk, { recursive: true }); for (const f of [rf, report, join(DIR, "提案.md")]) if (existsSync(f)) copyFileSync(f, join(desk, f.split("/").pop())); } catch {}
  // 通知：問題があるとき、または Claude がオーナーへの相談を書いたときだけ（out/pdca/notify.txt）
  const ask = join(DIR, "notify.txt");
  const askText = existsSync(ask) ? readFileSync(ask, "utf8").trim() : "";
  if (askText) { writeFileSync(ask, ""); }
  if (problems.length || askText) notify([...problems, askText].filter(Boolean).join("／"));
  if (problems.length) process.exitCode = 1;
}
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main().catch((e) => { log("毎日のPDCA：止まりました：" + e.message); notify("PDCA が止まりました：" + e.message); process.exitCode = 1; });
