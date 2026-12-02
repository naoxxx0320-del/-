#!/usr/bin/env node
// 自動化の状況（スマホでも見られる管理画面）：Mac の記録（out/*.txt）から今日の状況をまとめ、Google の管理画面に送る。
//   node src/status.mjs show   … まとめを表示するだけ（送らない）
//   node src/status.mjs send   … Google の管理画面に送る（auto.mjs の最後に毎時）
//   node src/status.mjs beat   … 生きている合図（5分ごと。launchd：jp.aromadiamond.portal-beat）。時刻・電源・作業用ブラウザ・最後の自動実行の時刻だけを送る。
//                                電源コードが抜けていたら Mac に通知する（30分に1回まで）。Google 側は15分届かなければオーナーにメールする（gas/status/Code.gs）。
// 送り先：config.local.json の statusUrl（Apps Script の「受け取り用」URL。node src/status-setup.mjs url で入れる）。
// 合言葉：Mac のキーチェーン「portal-status-gas」（node src/status-setup.mjs token で作る。画面やログには出さない）。
// 送る中身：各機能の今日の記録（セラピストの名前・時刻・投稿の題名・止まった理由）と Mac の状態だけ。
//   お客様の情報・パスワード・合言葉・トークンは含めない（記録にもともと書いていない。念のため送る前に消す）。
// 管理画面（Google 側）は gas/status/ のコード。見られるのはお店の Google アカウントでログインした本人だけ。
import { readFileSync, writeFileSync, mkdirSync, appendFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = join(dirname(fileURLToPath(import.meta.url)), "..");
const OUT = join(HERE, "out");

/** 管理画面に並べる機能（記録のファイルと、そのうちの行） */
export const FEATURES = [
  { key: "login", title: "ログインの確認", file: "autologin-log.txt" },
  { key: "shift", title: "出勤の反映（6サイト）", file: "auto-log.txt", filter: /^出勤 / },
  { key: "news", title: "ニュース", file: "news-log.txt" },
  { key: "vacancy", title: "空き時間の告知", file: "vacancy-log.txt" },
  { key: "diary", title: "写メ日記（駅ちか）", file: "diary-post-log.txt" },
  { key: "rx", title: "写メ日記（リラクシィ）", file: "rx-post-log.txt" },
  { key: "note", title: "写メNote（エステ魂）", file: "estama-note-log.txt" },
  { key: "boost", title: "上位表示・アピール", file: "boost-log.txt" },
  { key: "soku", title: "即セラ（エステ魂）", file: "estama-soku-log.txt" },
  { key: "gonow", title: "ご案内状況（エステ魂）", file: "estama-gonow-log.txt" },
  { key: "now", title: "今すぐの欄（エステラブ・駅ちか）", file: "now-status-log.txt" },
  { key: "rxshop", title: "リラクシィ店舗の本日の出勤", file: "rx-shop-daily-log.txt" },
  { key: "site", title: "お店のサイトの更新", file: "auto-log.txt", filter: /^サイトの組み立て直し/ },
  { key: "report", title: "週のレポート", file: "auto-log.txt", filter: /レポート/ },
];
const BAD = /止まりました|失敗|一致しなかった|できません|読めません|見つかりません|確認できません/;
const DONE = /登録しました|設定しました|投稿し、|転載し、|押しました|アピールしました|オンにしました|呼びかけを更新しました|で表示しました|すべて反映|呼び出しました|作りました|ログインし直しました/;
const MAX_ITEMS = 20, MAX_TEXT = 160;

/** 営業日（朝6時から）の始まりの時刻（ミリ秒）と日付 */
export function bizDay(nowMs) {
  const j = new Date(nowMs + 3 * 3600e3); // 日本時間 −6時間
  const start = Date.UTC(j.getUTCFullYear(), j.getUTCMonth(), j.getUTCDate()) - 3 * 3600e3;
  return { start, date: new Date(start + 9 * 3600e3).toISOString().slice(0, 10) };
}

const SITE_NAMES = { ekichika: "駅ちか", "esthe-ranking": "全国メンズエステランキング", esban: "エステ番長", estama: "エステ魂", eslove: "エステラブ", rx: "リラクシィ" };

/** 記録の文章から、念のため秘密に見えるものを消す（URL の ? 以降、長い英数字の並び、メールアドレス、電話番号） */
export function scrub(s) {
  return String(s)
    .replace(/(https?:\/\/[^\s?#]+)[?#][^\s」）]*/g, "$1")
    .replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, "（メール）")
    .replace(/\b0\d{1,4}-?\d{1,4}-?\d{3,4}\b/g, "（電話）")
    .replace(/\b[A-Za-z0-9_-]{32,}\b/g, "（省略）")
    .replace(/(^|[^\w-])(esthe-ranking|ekichika|esban|estama|eslove|rx)(?![\w-])/g, (m, a, k) => a + SITE_NAMES[k]) // サイトの記号を名前に
    .replace(/\s+/g, " ")
    .trim();
}

/** 記録のファイルの中身 → 今日の行 [{ t, text }]（時刻のない続きの行は入れない） */
export function todayLines(text, startMs) {
  const out = [];
  for (const l of String(text || "").split("\n")) {
    const t = Date.parse(l.slice(0, 24));
    if (!Number.isFinite(t) || !/^\d{4}-\d{2}-\d{2}T/.test(l) || t < startMs) continue;
    out.push({ t, text: l.slice(25) });
  }
  return out;
}

/** 管理画面に送るまとめを作る（通信しない）。logs = { ファイル名: 中身 } */
export function summarize({ logs, nowMs, browserOk = null }) {
  const { start, date } = bizDay(nowMs);
  const auto = todayLines(logs["auto-log.txt"], start);
  const runs = auto.filter((l) => /^---- 自動実行/.test(l.text) && !/予定の表示/.test(l.text));
  const ends = auto.filter((l) => /^(すべて終わりました|要確認：|自動実行：止まりました)/.test(l.text));
  const lastEnd = ends[ends.length - 1] || null;
  const lastRun = runs[runs.length - 1] || null;

  const attention = [];
  if (lastEnd && lastRun && lastEnd.t >= lastRun.t) {
    if (/^要確認：/.test(lastEnd.text)) {
      for (const p of lastEnd.text.replace(/^要確認：/, "").split("／").map((x) => x.trim()).filter(Boolean)) {
        attention.push({ level: /取り消し候補/.test(p) ? "yellow" : "red", text: scrub(p) });
      }
    } else if (/^自動実行：止まりました/.test(lastEnd.text)) attention.push({ level: "red", text: scrub(lastEnd.text) });
  } else if (lastRun && (!lastEnd || lastEnd.t < lastRun.t)) attention.push({ level: "yellow", text: "自動実行が動いている途中です（終わると更新されます）" });
  if (browserOk === false) attention.unshift({ level: "red", text: "作業用ブラウザが開いていません（Mac で node src/browser.mjs を実行してください）" });

  const features = FEATURES.map((f) => {
    let lines = todayLines(logs[f.file], start);
    if (f.filter) lines = lines.filter((l) => f.filter.test(l.text));
    const latest = lines[lines.length - 1] || null;
    const level = !latest ? "grey" : BAD.test(latest.text) ? "red" : "green";
    return {
      key: f.key, title: f.title, level,
      done: lines.filter((l) => DONE.test(l.text)).length,
      stopped: lines.filter((l) => BAD.test(l.text)).length,
      latest: latest ? { t: latest.t, text: scrub(latest.text).slice(0, MAX_TEXT) } : null,
      items: lines.slice(-MAX_ITEMS).reverse().map((l) => ({ t: l.t, text: scrub(l.text).slice(0, MAX_TEXT), bad: BAD.test(l.text) })),
    };
  });
  for (const f of features) if (f.level === "red" && !attention.some((a) => a.level === "red" && a.text.includes(f.title))) attention.push({ level: "red", text: `${f.title}：${f.latest.text}` });

  return {
    version: 1,
    generatedAt: nowMs,
    bizDate: date,
    mac: {
      browserOk,
      runsToday: runs.length,
      finishedToday: ends.length,
      lastRunAt: lastRun ? lastRun.t : null,
      lastEndAt: lastEnd ? lastEnd.t : null,
    },
    attention,
    features,
  };
}

/** Mac の通知：今日まだ知らせていない「要確認」だけ返し、知らせた記録を state に入れる */
export function newProblems(problems, state, date) {
  if (!state || state.date !== date) { state.date = date; state.sent = []; }
  const fresh = problems.filter((p) => !state.sent.includes(p));
  state.sent.push(...fresh);
  return fresh;
}

const read = (f) => { try { return readFileSync(join(OUT, f), "utf8"); } catch { return ""; } };

async function browserAlive(url) {
  try { const r = await fetch(`${url.replace(/\/$/, "")}/json/version`, { signal: AbortSignal.timeout(4000) }); return r.ok; } catch { return false; }
}

export async function collect(config, nowMs = Date.now()) {
  const files = [...new Set(FEATURES.map((f) => f.file))];
  const logs = Object.fromEntries(files.map((f) => [f, read(f)]));
  const browserOk = await browserAlive(config.browserCdpUrl || "http://127.0.0.1:9333");
  return summarize({ logs, nowMs, browserOk });
}

function token() {
  const r = spawnSync("/usr/bin/security", ["find-generic-password", "-s", "portal-status-gas", "-w"], { encoding: "utf8" });
  return r.status === 0 ? r.stdout.trim() : "";
}
export const URL_RE = /^https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec$/;

/** pmset -g batt の文字から電源の状態（通信しない） */
export function parsePower(text) {
  const t = String(text || "");
  const pct = Number((t.match(/(\d+)%/) || [])[1]);
  return { ac: /AC Power/.test(t) ? true : /Battery Power/.test(t) ? false : null, battery: Number.isFinite(pct) ? pct : null };
}

async function post(url, body) {
  const res = await fetch(url, { method: "POST", headers: { "content-type": "text/plain;charset=utf-8" }, body: JSON.stringify(body), redirect: "follow", signal: AbortSignal.timeout(30000) });
  const txt = await res.text();
  let j = null; try { j = JSON.parse(txt); } catch {}
  if (!j) throw new Error(`管理画面の応答を読めません（${res.status}）。Apps Script を「全員」がアクセスできる設定で公開したか確かめてください`);
  if (!j.ok) throw new Error(`管理画面が受け取りませんでした（${j.error || "理由なし"}）`);
  return j;
}

async function beat(config) {
  const power = parsePower(spawnSync("/usr/bin/pmset", ["-g", "batt"], { encoding: "utf8" }).stdout);
  const browserOk = await browserAlive(config.browserCdpUrl || "http://127.0.0.1:9333");
  const auto = todayLines(read("auto-log.txt"), Date.now() - 6 * 3600e3);
  const lastRun = [...auto].reverse().find((l) => /^---- 自動実行/.test(l.text));
  const lastEnd = [...auto].reverse().find((l) => /^(すべて終わりました|要確認：|自動実行：止まりました)/.test(l.text));
  // 電源コードが抜けているときは Mac に通知（30分に1回まで）
  if (power.ac === false) {
    const f = join(OUT, "power-alert.json");
    let last = 0; try { last = JSON.parse(readFileSync(f, "utf8")).at || 0; } catch {}
    if (Date.now() - last > 30 * 60e3) {
      spawnSync("/usr/bin/osascript", ["-e", `display notification "電源コードが抜けています（電池 ${power.battery ?? "?"}%）。つながないと自動実行が止まります" with title "掲載サイトの自動更新" sound name "Basso"`]);
      mkdirSync(OUT, { recursive: true, mode: 0o700 }); writeFileSync(f, JSON.stringify({ at: Date.now() }));
    }
  }
  // 古い Apps Script（合図を知らない版）に送ると状況が空で上書きされるため、Google 側を新しくしてから config.local.json の statusBeat を true にする
  if (config.statusBeat !== true) { console.log("合図：Google 側の準備待ちのため送っていません（電源の確認だけしました）"); return; }
  const url = String(config.statusUrl || "").trim(), t = token();
  if (!url || !URL_RE.test(url) || !t) { console.log("合図：送り先・合言葉が未設定です"); return; }
  await post(url, { token: t, beat: { at: Date.now(), ac: power.ac, battery: power.battery, browserOk, lastRunAt: lastRun ? lastRun.t : null, lastEndAt: lastEnd ? lastEnd.t : null } });
  console.log(`合図：送りました（電源 ${power.ac === false ? "電池" : power.ac ? "AC" : "不明"}・ブラウザ ${browserOk ? "開いている" : "閉じている"}）`);
}

async function main() {
  const cmd = process.argv[2] || "show";
  if (!["show", "send", "beat"].includes(cmd)) throw new Error("使い方：node src/status.mjs show | send | beat");
  const config = JSON.parse(readFileSync(join(HERE, "config.local.json"), "utf8"));
  if (cmd === "beat") return beat(config);
  const status = await collect(config);
  if (cmd === "show") {
    console.log(`自動化の状況（${status.bizDate}）：自動実行 ${status.mac.runsToday}回／終わった ${status.mac.finishedToday}回、作業用ブラウザ ${status.mac.browserOk ? "開いている" : "開いていない"}`);
    for (const a of status.attention) console.log(`  [${a.level === "red" ? "赤" : "黄"}] ${a.text}`);
    for (const f of status.features) console.log(`  ${{ green: "●", red: "×", grey: "－" }[f.level]} ${f.title}：今日 ${f.done}件${f.stopped ? `（止まった ${f.stopped}件）` : ""}${f.latest ? `／最後：${f.latest.text.slice(0, 60)}` : ""}`);
    return;
  }
  const url = String(config.statusUrl || "").trim();
  if (!url) { console.log("管理画面：送り先が未設定です（node src/status-setup.mjs url）"); return; }
  if (!URL_RE.test(url)) throw new Error("config.local.json の statusUrl が Apps Script の URL ではありません");
  const t = token();
  if (!t) { console.log("管理画面：合言葉が未設定です（node src/status-setup.mjs token）"); return; }
  await post(url, { token: t, status });
  const msg = `管理画面：送りました（要確認 ${status.attention.length}件）`;
  console.log(msg);
  mkdirSync(OUT, { recursive: true, mode: 0o700 });
  writeFileSync(join(OUT, "status-last.json"), JSON.stringify({ sentAt: Date.now() }));
}
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main().catch((e) => {
  console.log("管理画面：止まりました：" + e.message);
  try { mkdirSync(OUT, { recursive: true, mode: 0o700 }); appendFileSync(join(OUT, "status-log.txt"), `${new Date().toISOString()} 止まりました：${e.message}\n`); } catch {}
  process.exitCode = 1;
});
