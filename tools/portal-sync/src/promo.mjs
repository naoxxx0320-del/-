#!/usr/bin/env node
// オーナー代行：夕方の確認で、今夜の空きが多ければ本日限定の割引を出す（オーナーの指示 2026-12-09「オーナーとして動いて」。
// 任された範囲と目安は docs/portal-sync/owner-mode.md）。毎時の自動実行（src/auto.mjs）から呼ばれ、1営業日に1回だけ判断する。
//   node src/promo.mjs plan   … 今の判断と、出す文章を表示するだけ（何も書き込まない）
//   node src/promo.mjs run    … 夕方（17〜19時）の最初の回で判断し、当てはまれば出す
// 目安（すべて満たしたときだけ出す）：
//   ・17:00〜18:59 の最初の確認（1営業日に1回だけ判断）
//   ・今夜これからの出勤が合わせて2時間以上あり、そのうち半分以上が空いている（予約の公開空き状況から。読めなければ出さない）
//   ・直近2日に本日限定の割引を出していない／直近7日で2回未満（週2回まで）
// 中身は 12/5・12/7・12/9 と同じ（4,000円OFF・本日のご来店限定・どなたでも・全コース・併用不可・指名料/オプション/延長は対象外）。
// 出す先：ニュース（全サイト。src/news.mjs post）、エステ魂クーポン欄の差し替え（翌営業日に自動で戻る）、エステ魂リアルタイム集客、
//   リラクシィ店舗アカウント、自社サイトの割引ページ（src/site-refresh.mjs が組み立て直しのたびに渡す）。
// 止めるときは config.local.json の auto.promo を false に。記録：out/promo-state.json、out/promo-log.txt
import { readFileSync, writeFileSync, mkdirSync, appendFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { siteTime, bizToday } from "./shifts.mjs";
import { RT_LIMITS } from "./estama-realtime.mjs";

const HERE = join(dirname(fileURLToPath(import.meta.url)), "..");
const REPO = join(HERE, "..", "..");
const OUT = join(HERE, "out");
export const STATE = join(OUT, "promo-state.json");

export const PROMO = { amount: 4000, from: 17 * 60, to: 19 * 60, ratio: 0.5, minRemainMin: 120, gapDays: 2, weekMax: 2 };
const WEEK = ["日", "月", "火", "水", "木", "金", "土"];
const addDays = (iso, n) => new Date(Date.parse(iso + "T00:00:00Z") + n * 86400e3).toISOString().slice(0, 10);
const md = (iso) => { const [, m, d] = iso.split("-").map(Number); return `${m}/${d}`; };
const wd = (iso) => WEEK[new Date(iso + "T00:00:00Z").getUTCDay()];
const yen = (n) => n.toLocaleString("ja-JP");

/** これまでに本日限定の割引を出した日：割引の元データ（id が honjitsu で始まり、1日だけのもの）と、この仕組みの記録 */
export function pastPromoDays(offers, state) {
  const a = ((offers && offers.items) || []).filter((o) => /^honjitsu/.test(o.id || "") && o.since && o.since === o.until).map((o) => o.since);
  const b = Object.entries((state && state.days) || {}).filter(([, v]) => v && v.go).map(([d]) => d);
  return [...new Set([...a, ...b])].sort();
}

/** 今夜これからの出勤（分の合計）と、そのうちの空き（分の合計） */
export function tonight({ shifts, windows, nowMin }) {
  let remain = 0;
  for (const s of shifts || []) if (s.start != null && s.end != null && s.end > nowMin) remain += s.end - Math.max(s.start, nowMin);
  const free = (windows || []).reduce((t, w) => t + Math.max(0, w.end - w.start), 0);
  return { remain, free };
}

/** 出すかどうか（理由つき）。history：これまでに出した日 */
export function promoDecision({ today, nowMin, shifts, windows, history = [], decided = false }) {
  if (decided) return { go: false, reason: "今日はもう判断しました" };
  if (nowMin < PROMO.from || nowMin >= PROMO.to) return { go: false, reason: "夕方（17〜19時）の確認ではありません" };
  const { remain, free } = tonight({ shifts, windows, nowMin });
  const recent = history.filter((d) => d >= addDays(today, -PROMO.gapDays) && d < today);
  if (history.includes(today)) return { go: false, reason: "今日はもう出しています", remain, free };
  if (recent.length) return { go: false, reason: `直近2日に出しています（${recent.map(md).join("・")}）`, remain, free };
  const week = history.filter((d) => d >= addDays(today, -6) && d < today);
  if (week.length >= PROMO.weekMax) return { go: false, reason: `直近7日で${week.length}回出しています（週2回まで）`, remain, free };
  if (remain < PROMO.minRemainMin) return { go: false, reason: `今夜これからの出勤が${remain}分で少ないため`, remain, free };
  if (free < remain * PROMO.ratio) return { go: false, reason: `空きが半分未満のため（空き${free}分／出勤${remain}分）`, remain, free };
  return { go: true, reason: `今夜の空きが多いため（空き${free}分／出勤${remain}分）`, remain, free };
}

/** 料金の例（料金表の 90分・120分 コースだけ。無ければ出さない） */
export function examples(price, amount) {
  const c = ((price && price.courses) || []).filter((x) => /^(90|120)分コース$/.test(x.title || "") && Number.isFinite(x.price) && x.price > amount);
  return c.map((x) => ({ min: x.title.replace("コース", ""), before: x.price, after: x.price - amount }));
}

/** 出す文章（ニュース・クーポン欄・リアルタイム集客・リラクシィ） */
export function promoTexts({ today, amount = PROMO.amount, shifts, nowMin, price }) {
  const day = `${md(today)}(${wd(today)})`;
  const people = (shifts || []).filter((s) => s.start != null && s.end != null && s.end > nowMin).slice(0, 4);
  const who = people.map((s) => `${s.name}さん ${siteTime(s.start)}〜${siteTime(s.end)}`);
  const ex = examples(price, amount);
  const exLine = ex.map((e) => `${e.min} ${yen(e.before)}円→${yen(e.after)}円`).join("、");
  const off = `${yen(amount)}円OFF`;
  const cond = "ご予約時に「本日限定クーポン」とお伝えください。他の割引との併用不可・指名料/オプション/延長は対象外です。";
  const news = {
    type: "offer",
    title: `【本日限定】全コース${off}✨`,
    body: [
      `本日${day}限定のスペシャルクーポンです✨`, `ご来店のお客様は、全コース${off}！`, "",
      ...(ex.length ? [`例）${ex.map((e) => `${e.min} ${yen(e.before)}円 → ${yen(e.after)}円`).join("\n　　")}`, ""] : []),
      ...(who.length ? [`■ 本日の出勤：${who.join("、")}`, "　ご予約の状況により埋まっている場合がございます。お早めにお問い合わせください。", ""] : []),
      "■ ご利用条件", `・本日${day}のご来店に限ります`, "・ご予約時に「本日限定クーポン」とお伝えください", "・他の割引との併用はできません", "・指名料・オプション・延長は対象外です", "",
      "ご予約・お問い合わせを心よりお待ちしております。",
    ].join("\n"),
    therapist: people[0] ? people[0].name : undefined,
  };
  const coupon = {
    title: `【本日${md(today)}限定】全コース${off}`,
    body: `本日${day}のご来店に限り、全コース${off}。${ex.length ? `例：${ex.map((e) => `${e.min}${yen(e.before)}円→${yen(e.after)}円`).join("、")}。` : ""}ご予約時に「本日限定クーポン」とお伝えください。割引の併用はできません。指名料・オプション・延長は対象外です。`,
  };
  let rtBody = [`本日${day}限定！ご来店のお客様は全コース${off}✨`, ...(exLine ? [`例）${exLine}`] : []), ...(who.length ? [`本日の出勤：${who.join("、")}`] : []), cond, "ご予約お待ちしております。"].join("\n");
  if ([...rtBody].length > RT_LIMITS.body) rtBody = [`本日${day}限定！ご来店のお客様は全コース${off}✨`, ...(who.length ? [`本日の出勤：${who.join("、")}`] : []), cond].join("\n");
  const realtime = { title: `【本日${md(today)}限定】全コース${off}`, body: rtBody };
  const rx = [`【本日${md(today)}限定】全コース${off}✨`, ...(who.length ? [`本日の出勤：${people.map((s) => `${s.name} ${siteTime(s.start)}〜${siteTime(s.end)}`).join("、")}`] : []), ...(ex[0] ? [`${ex[0].min} ${yen(ex[0].before)}円→${yen(ex[0].after)}円`] : []), "ご予約時に「本日限定クーポン」とお伝えください（他の割引と併用不可）", "ご予約お待ちしております🌸"].join("\n");
  return { news, coupon, realtime, rx };
}

/** 自社サイトへ渡す印（"YYYY-MM-DD|4000"）。今日出していなければ空 */
export function siteInput(state, today) {
  const d = state && state.days && state.days[today];
  return d && d.go && Number(d.amount) > 0 ? `${today}|${Number(d.amount)}` : "";
}

const readJSON = (p, fb) => { try { return JSON.parse(readFileSync(p, "utf8")); } catch { return fb; } };
const log = (s) => { console.log(s); mkdirSync(OUT, { recursive: true, mode: 0o700 }); appendFileSync(join(OUT, "promo-log.txt"), `${new Date().toISOString()} ${s}\n`); };

async function main() {
  const cmd = process.argv[2] || "plan";
  if (!["plan", "run"].includes(cmd)) throw new Error("使い方：node src/promo.mjs plan | run");
  const config = readJSON(join(HERE, "config.local.json"), {});
  if ((config.auto || {}).promo === false) { console.log("本日限定の割引（自動）：止めています（config.local.json の auto.promo）"); return; }
  const today = bizToday();
  const midnightMs = Date.parse(today + "T00:00:00+09:00");
  const nowMs = Date.now();
  const nowMin = Math.floor((nowMs - midnightMs) / 60000);
  const state = readJSON(STATE, { days: {} }); state.days ||= {};
  const offers = readJSON(join(REPO, "data", "offers.json"), { items: [] });
  const history = pastPromoDays(offers, state);
  const decided = !!state.days[today];
  if (cmd === "run" && (decided || nowMin < PROMO.from || nowMin >= PROMO.to)) {
    console.log(`本日限定の割引（自動）：${decided ? (state.days[today].go ? "今日は出しました" : `今日は出しません（${state.days[today].reason}）`) : "夕方（17〜19時）の確認ではありません"}`);
    return;
  }
  const { loadSource, displayNameMap } = await import("./source.mjs");
  const { collectShifts } = await import("./shifts.mjs");
  const { freeWindows, prepOf } = await import("./news/vacancy.mjs");
  const { readBusy } = await import("./vacancy.mjs");
  const { blockedNames, withoutFull, applyArrivals } = await import("./full-today.mjs");
  const { schedule, roster } = await loadSource(config);
  const shifts = applyArrivals(collectShifts(schedule, displayNameMap(roster)).shifts.filter((s) => s.date === today), today);
  let busy;
  try { busy = await readBusy(today); } catch (e) { log(`本日限定の割引（自動）：予約の空き状況を読めないため、出しません（${e.message}）`); return; }
  const windows = withoutFull(freeWindows({ shifts, busy, midnightMs, nowMs, prepMin: prepOf(config) }), blockedNames(today));
  const dec = promoDecision({ today, nowMin: cmd === "plan" ? Math.max(nowMin, PROMO.from) : nowMin, shifts, windows, history, decided: cmd === "run" && decided });
  const price = readJSON(join(REPO, "data", "price.json"), {});
  const t = promoTexts({ today, shifts, nowMin, price });
  if (cmd === "plan") {
    console.log(`本日限定の割引（自動）：${dec.go ? "出します" : "出しません"}（${dec.reason}）／これまで：${history.slice(-5).join("・") || "なし"}`);
    console.log(`\n■ ニュース\n  題名：${t.news.title}\n${t.news.body.split("\n").map((l) => "    " + l).join("\n")}`);
    console.log(`\n■ エステ魂 クーポン欄\n  題名：${t.coupon.title}\n    ${t.coupon.body}`);
    console.log(`\n■ エステ魂 リアルタイム集客\n  題名：${t.realtime.title}\n${t.realtime.body.split("\n").map((l) => "    " + l).join("\n")}`);
    console.log(`\n■ リラクシィ店舗\n${t.rx.split("\n").map((l) => "    " + l).join("\n")}`);
    return;
  }
  state.days[today] = { go: dec.go, reason: dec.reason, amount: dec.go ? PROMO.amount : 0, at: new Date().toISOString() };
  writeFileSync(STATE, JSON.stringify(state, null, 1));
  if (!dec.go) { log(`本日限定の割引（自動）：出しません（${dec.reason}）`); return; }
  log(`本日限定の割引（自動）：出します（${dec.reason}）`);
  const results = [];
  // ① ニュース（全サイト）
  const nf = join(OUT, `promo-news-${today}.json`), cf = join(OUT, `promo-coupon-${today}.json`);
  writeFileSync(nf, JSON.stringify(t.news)); writeFileSync(cf, JSON.stringify(t.coupon));
  const run = (args, ms) => { const r = spawnSync(process.execPath, args, { cwd: HERE, encoding: "utf8", timeout: ms }); return { ok: r.status === 0, out: `${r.stdout || ""}${r.stderr || ""}` }; };
  const n = run(["src/news.mjs", "post", "--file", nf], 15 * 60e3);
  for (const l of n.out.split("\n").filter((x) => /臨時のお知らせ/.test(x))) results.push(l.trim());
  // ② エステ魂のクーポン欄（早割を本日限定に差し替え。翌営業日の最初の自動実行で戻る）
  const c = run(["src/estama-coupon-swap.mjs", "swap", cf], 5 * 60e3);
  results.push("エステ魂 クーポン欄：" + (c.out.split("\n").filter(Boolean).pop() || "（結果なし）"));
  // ③ エステ魂リアルタイム集客・④ リラクシィ店舗
  const { chromium } = await import("playwright");
  const b = await chromium.connectOverCDP(config.browserCdpUrl || "http://127.0.0.1:9333", { timeout: 10000 }).catch(() => null);
  if (!b) results.push("リアルタイム集客・リラクシィ：作業用ブラウザが開いていないため出せません");
  else {
    const ctx = b.contexts()[0], page = await ctx.newPage();
    try {
      if ((config.auto || {}).estamaRealtime !== false) {
        const { postEstamaRealtime } = await import("./estama-realtime.mjs");
        try { const r = await postEstamaRealtime(page, t.realtime); results.push("エステ魂 リアルタイム集客：" + (r.already ? "同じ題名がすでに表示中" : r.ok ? "出しました" : "操作はしましたが確認できません")); }
        catch (e) { results.push("エステ魂 リアルタイム集客：止まりました：" + e.message.split("\n")[0]); }
      }
      try {
        const { postAsRelaxi, SHOP, whoAmI } = await import("./rx-post.mjs");
        await page.goto("https://rx-sns.jp/", { waitUntil: "load" }); await page.waitForTimeout(2500);
        const me = await whoAmI(page).catch(() => null);
        if (me !== SHOP) results.push("リラクシィ店舗：店舗アカウントでログインしていないため出しません");
        else { const r = await postAsRelaxi(ctx, page, { handle: SHOP, post: t.rx, files: [] }); results.push("リラクシィ店舗：" + (r.ok ? (r.already ? "同じ内容がすでにあります" : "出しました") : "操作はしましたが確認できません")); }
      } catch (e) { results.push("リラクシィ店舗：止まりました：" + e.message.split("\n")[0]); }
    } finally { await page.close().catch(() => {}); await b.close().catch(() => {}); }
  }
  // ⑤ 自社サイト：この後の組み立て直し（src/site-refresh.mjs）が、割引ページに本日限定を載せる
  results.push("自社サイト：次の組み立て直しで割引ページに載せます");
  for (const r of results) log("  " + r);
  if (results.some((r) => /止まりました|出せません|確認できません/.test(r))) process.exitCode = 1;
}
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main().catch((e) => { log("本日限定の割引（自動）：止まりました：" + e.message); process.exitCode = 1; });
