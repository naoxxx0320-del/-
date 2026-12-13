#!/usr/bin/env node
// X（旧Twitter）のお店のアカウントへの自動投稿（オーナーの指示 2026-12-14「Twitterも自動化して。許可はとってます」）。
// ※ 同じ日にオーナーが「やっぱTwitterは辞めます」。毎時の自動実行（auto.mjs）からは外してあり、動かない。再開するときは auto.mjs に呼び出しを戻す。
// オーナーの選択：お店のアカウントだけ／本日の出勤・空き時間の告知・割引・写メ日記と新人紹介／1日3〜5回。
// X の規約で、画面を自動で操作する投稿は禁止。公式の API（OAuth 2.0。新しいアプリは OAuth 1.0a を使えない）だけを使う。
// 料金：X の API は前払いの従量課金（2026-12 確認：投稿1件 $0.015、URL 入りの投稿は1件 $0.200）。URL は入れない。1日 MAX_PER_DAY 件まで。
//   node src/x-post.mjs plan   … 今出す予定の投稿を表示するだけ（API は使わない）
//   node src/x-post.mjs run    … 時間が来たものを出す（毎時の自動実行から）
//   node src/x-post.mjs me     … つながっているアカウント名を確かめる
// 鍵：キーチェーン portal-sync-x-client（Client ID）・portal-sync-x-secret（Client Secret）・portal-sync-x-refresh（更新用の鍵）。
//   「X（旧Twitter）の自動投稿を設定.command」で保存する。表示・記録しない。未設定なら何もしない。
// 止めるときは config.local.json の auto.x を false に。記録：out/x-state.json・out/x-log.txt
import { readFileSync, writeFileSync, mkdirSync, appendFileSync, existsSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { bizToday, siteTime } from "./shifts.mjs";
import { SAFE } from "./news/photos.mjs";
const safeName = (names) => (names || []).find((n) => SAFE[n]) || null; // 写真は規約に合うと目視で選んだ人だけ

const HERE = join(dirname(fileURLToPath(import.meta.url)), "..");
const REPO = join(HERE, "..", "..");
const OUT = join(HERE, "out");
const STATE = join(OUT, "x-state.json");
const API = "https://api.x.com";
export const MAX_PER_DAY = 5;
export const TAGS = "#亀戸 #メンズエステ #アロマダイヤモンド";
const WEEK = ["日", "月", "火", "水", "木", "金", "土"];
const md = (iso) => { const [, m, d] = iso.split("-").map(Number); return `${m}/${d}(${WEEK[new Date(iso + "T00:00:00Z").getUTCDay()]})`; };
const yen = (n) => Number(n).toLocaleString("ja-JP");

// ---- 文字数（X の数え方：日本語などは1文字を2と数える。上限 280） ----
export function weightedLength(text) {
  let n = 0;
  for (const ch of String(text)) {
    const c = ch.codePointAt(0);
    const light = (c <= 0x10ff) || (c >= 0x2000 && c <= 0x200d) || (c >= 0x2010 && c <= 0x201f) || (c >= 0x2032 && c <= 0x2037);
    n += light ? 1 : 2;
  }
  return n;
}
/** 上限に収める：行を後ろから外し（最後の行＝タグは残す）、それでも長ければ文字で切る */
export function fitTweet(text, max = 280) {
  if (weightedLength(text) <= max) return text;
  const lines = String(text).split("\n");
  const tail = lines.length > 1 ? lines.pop() : "";
  while (lines.length > 1 && weightedLength([...lines, tail].join("\n")) > max) lines.pop();
  let out = [...lines, tail].filter((l) => l !== undefined).join("\n");
  while (weightedLength(out) > max) out = [...out].slice(0, -2).join("") ;
  return out;
}
/** URL を含まないこと（URL 入りは料金が13倍） */
export const hasUrl = (t) => /https?:\/\/|www\.|\.(com|jp|net)\b/i.test(t);

// ---- 投稿の中身（通信しない） ----
export function shiftTweet({ today, shifts }) {
  const list = (shifts || []).filter((s) => s.start != null);
  if (!list.length) return null;
  const lines = list.slice(0, 6).map((s) => `・${s.name}さん ${siteTime(s.start)}〜${s.end != null ? siteTime(s.end) : ""}`);
  return { kind: "shift", key: `shift:${today}`, text: fitTweet([`【本日の出勤】${md(today)}`, ...lines, list.length > 6 ? `ほか${list.length - 6}名` : "", "ご予約お待ちしております🌸", TAGS].filter(Boolean).join("\n")), photo: safeName(list.map((x) => x.name)) };
}
export function vacancyTweet({ today, windows, slot }) {
  if (!windows || !windows.length) return null;
  const lines = windows.slice(0, 5).map((w) => `・${w.name}さん ${siteTime(w.start)}〜${siteTime(w.end)}`);
  return { kind: "vacancy", key: `vacancy:${today}:${slot}`, text: fitTweet([`【本日の空き】${md(today)}`, "今からご案内できるお時間です✨", ...lines, "お早めにお問い合わせください", TAGS].join("\n")), photo: safeName(windows.map((x) => x.name)) };
}
export function offerTweet({ today, offer, promo = false }) {
  if (!offer) return null;
  const head = promo ? `【本日${md(today).replace(/\(.\)$/, "")}限定】全コース${yen(offer.amount)}円OFF✨` : `【${offer.name}】${offer.badge ? offer.badge + " " : ""}${yen(offer.amount)}円OFF`;
  const body = promo
    ? ["本日のご来店のお客様は、全コース" + yen(offer.amount) + "円OFF！", "ご予約時に「本日限定クーポン」とお伝えください", "他の割引との併用不可・指名料/オプション/延長は対象外"]
    : [offer.target ? `対象：${offer.target}` : "", offer.courses ? `コース：${offer.courses}` : "", "ご予約時にお申し出ください（割引の併用不可）"].filter(Boolean);
  return { kind: promo ? "promo" : "offer", key: promo ? `promo:${today}` : `offer:${today}:${offer.id}`, text: fitTweet([head, ...body, TAGS].join("\n")), photo: null };
}
export function diaryTweet({ diary, isNew = false }) {
  if (!diary) return null;
  const first = String(diary.text || "").split("\n").map((l) => l.trim()).filter(Boolean).slice(0, 3).join("\n");
  const head = isNew ? `【新人】${diary.disp}さんが入店しました✨` : `【写メ日記】${diary.disp}さん`;
  return { kind: "diary", key: `diary:${diary.id}`, text: fitTweet([head, first.replace(/https?:\/\/\S+/g, ""), TAGS].filter(Boolean).join("\n")), photo: safeName([diary.disp]), who: diary.disp };
}

/** 今出すもの（1日の上限まで）。優先：割引（本日限定）→ 出勤 → 空き → 割引（いつもの）→ 写メ日記・新人 */
export function dueTweets({ nowMin, state, today, shiftT, vacancyT, promoT, offerT, diaryT, max = MAX_PER_DAY }) {
  const day = (state.days && state.days[today]) || { keys: [] };
  const done = new Set(day.keys);
  let room = max - day.keys.length;
  const out = [];
  const add = (t, ok) => { if (room > 0 && t && ok && !done.has(t.key) && !hasUrl(t.text)) { out.push(t); room--; } };
  add(promoT, true);
  add(shiftT, nowMin >= 11 * 60);
  add(vacancyT, true);
  add(offerT, nowMin >= 13 * 60 && !day.keys.some((k) => /^(offer|promo):/.test(k)));
  add(diaryT, nowMin >= 14 * 60 && !day.keys.some((k) => /^diary:/.test(k)));
  return out;
}

// ---- API（鍵はキーチェーンから。表示・記録しない） ----
const kc = (service) => { const r = spawnSync("/usr/bin/security", ["find-generic-password", "-s", service, "-w"], { encoding: "utf8" }); return r.status === 0 ? r.stdout.replace(/\n$/, "") : null; };
const kcSave = (service, value) => spawnSync("/usr/bin/security", ["add-generic-password", "-U", "-s", service, "-a", "x", "-w", value], { encoding: "utf8" }).status === 0;
const scrub = (s) => String(s).replace(/[A-Za-z0-9_\-]{30,}/g, "（鍵）").slice(0, 300);

export async function accessToken() {
  const id = kc("portal-sync-x-client"), secret = kc("portal-sync-x-secret"), refresh = kc("portal-sync-x-refresh");
  if (!id || !refresh) return null;
  const body = new URLSearchParams({ grant_type: "refresh_token", refresh_token: refresh, ...(secret ? {} : { client_id: id }) });
  const headers = { "Content-Type": "application/x-www-form-urlencoded", ...(secret ? { Authorization: "Basic " + Buffer.from(`${id}:${secret}`).toString("base64") } : {}) };
  const res = await fetch(`${API}/2/oauth2/token`, { method: "POST", headers, body, signal: AbortSignal.timeout(20000) });
  const j = await res.json().catch(() => ({}));
  if (!res.ok || !j.access_token) throw new Error(`X の鍵の更新に失敗しました（${res.status} ${scrub(j.error_description || j.error || "")}）。「X（旧Twitter）の自動投稿を設定.command」をもう一度開いてください`);
  if (j.refresh_token && j.refresh_token !== refresh) kcSave("portal-sync-x-refresh", j.refresh_token); // 更新用の鍵は使うたびに変わることがある
  return j.access_token;
}
export async function me(token) {
  const res = await fetch(`${API}/2/users/me`, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(20000) });
  const j = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`アカウントを読めません（${res.status}）`);
  return j.data && j.data.username;
}
async function upload(token, file) {
  const fd = new FormData();
  fd.append("media", new Blob([readFileSync(file)]), "photo.jpg");
  fd.append("media_category", "tweet_image");
  const res = await fetch(`${API}/2/media/upload`, { method: "POST", headers: { Authorization: `Bearer ${token}` }, body: fd, signal: AbortSignal.timeout(60000) });
  const j = await res.json().catch(() => ({}));
  if (!res.ok || !(j.data && j.data.id)) throw new Error(`写真を上げられません（${res.status} ${scrub(JSON.stringify(j.errors || j.detail || ""))}）`);
  return String(j.data.id);
}
async function createPost(token, text, mediaId) {
  if (hasUrl(text)) throw new Error("URL 入りの投稿は料金が高いため出しません");
  const res = await fetch(`${API}/2/tweets`, { method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body: JSON.stringify({ text, ...(mediaId ? { media: { media_ids: [mediaId] } } : {}) }), signal: AbortSignal.timeout(30000) });
  const j = await res.json().catch(() => ({}));
  if (res.status !== 201 || !(j.data && j.data.id)) throw new Error(`投稿できませんでした（${res.status} ${scrub(JSON.stringify(j.errors || j.detail || j.title || ""))}）`);
  return String(j.data.id);
}

const readJSON = (p, fb) => { try { return JSON.parse(readFileSync(p, "utf8")); } catch { return fb; } };
const log = (s) => { console.log(s); mkdirSync(OUT, { recursive: true, mode: 0o700 }); appendFileSync(join(OUT, "x-log.txt"), `${new Date().toISOString()} ${s}\n`); };

async function main() {
  const cmd = process.argv[2] || "plan";
  if (!["plan", "run", "me"].includes(cmd)) throw new Error("使い方：node src/x-post.mjs plan | run | me");
  const config = readJSON(join(HERE, "config.local.json"), {});
  if (cmd === "me") { const t = await accessToken(); console.log(t ? `X：@${await me(t)} につながっています` : "X：まだ設定されていません（「X（旧Twitter）の自動投稿を設定.command」）"); return; }
  if (cmd === "run" && (config.auto || {}).x === false) { console.log("X：止めています（config.local.json の auto.x）"); return; }
  if (cmd === "run" && process.platform === "darwin" && !kc("portal-sync-x-refresh")) { console.log("X：まだ設定されていません（「X（旧Twitter）の自動投稿を設定.command」）"); return; }
  const today = bizToday();
  const midnightMs = Date.parse(today + "T00:00:00+09:00"), nowMs = Date.now();
  const nowMin = Math.floor((nowMs - midnightMs) / 60000);
  const state = readJSON(STATE, { days: {} }); state.days ||= {};
  const { loadSource, displayNameMap } = await import("./source.mjs");
  const { collectShifts } = await import("./shifts.mjs");
  const { schedule, roster } = await loadSource(config);
  const { applyArrivals, blockedNames, withoutFull } = await import("./full-today.mjs");
  const shifts = applyArrivals(collectShifts(schedule, displayNameMap(roster)).shifts.filter((s) => s.date === today), today);
  const shiftT = shiftTweet({ today, shifts });
  // 空き：15時・19時の回だけ（11時は出勤の投稿と重なるため）。読めなければ出さない
  let vacancyT = null;
  const slot = [15 * 60, 19 * 60].filter((s) => nowMin >= s && nowMin < s + 60)[0];
  if (slot != null) {
    try {
      const { readBusy } = await import("./vacancy.mjs");
      const { freeWindows, prepOf } = await import("./news/vacancy.mjs");
      const windows = withoutFull(freeWindows({ shifts, busy: await readBusy(today), midnightMs, nowMs, prepMin: prepOf(config) }), blockedNames(today));
      vacancyT = vacancyTweet({ today, windows, slot: slot / 60 });
    } catch (e) { log(`X：空き状況を読めないため、空きの投稿は出しません（${e.message}）`); }
  }
  const offers = (readJSON(join(REPO, "data", "offers.json"), { items: [] }).items || []).filter((o) => (!o.since || o.since <= today) && (!o.until || today <= o.until));
  const promoDay = (readJSON(join(OUT, "promo-state.json"), { days: {} }).days || {})[today];
  const promoT = promoDay && promoDay.go ? offerTweet({ today, offer: { amount: promoDay.amount }, promo: true }) : null;
  const standing = offers.filter((o) => !/^honjitsu|^japancup/.test(o.id || ""));
  const rot = Object.keys(state.days).length;
  const offerT = standing.length ? offerTweet({ today, offer: standing[rot % standing.length] }) : null;
  let diaryT = null;
  try {
    const { fetchDiary } = await import("./diary-post.mjs");
    const list = await fetchDiary(roster);
    const posted = new Set(Object.values(state.days).flatMap((d) => d.keys || []).filter((k) => k.startsWith("diary:")).map((k) => k.slice(6)));
    const since = new Date(nowMs - 36 * 3600e3).toISOString().slice(0, 16).replace("T", " ");
    const fresh = list.filter((d) => !posted.has(String(d.id)) && String(d.at) >= since).sort((a, b) => (a.at < b.at ? 1 : -1))[0];
    const newcomers = new Set((roster || []).filter((t) => t.isNew).map((t) => t.nameFull || t.name));
    if (fresh) diaryT = diaryTweet({ diary: fresh, isNew: newcomers.has(fresh.disp) && !Object.values(state.days).some((d) => (d.introduced || []).includes(fresh.disp)) });
  } catch (e) { log(`X：写メ日記を読めません（${e.message}）`); }
  const due = dueTweets({ nowMin, state, today, shiftT, vacancyT, promoT, offerT, diaryT });
  if (cmd === "plan") {
    console.log(`X：今日 ${(state.days[today] || { keys: [] }).keys.length}/${MAX_PER_DAY}件。今出すもの ${due.length}件`);
    for (const t of [shiftT, vacancyT, promoT, offerT, diaryT].filter(Boolean)) console.log(`\n■ ${t.kind}${due.includes(t) ? "（今出す）" : ""}　${weightedLength(t.text)}/280\n${t.text.split("\n").map((l) => "    " + l).join("\n")}`);
    return;
  }
  if (!due.length) { console.log(`X：今出すものはありません（今日 ${(state.days[today] || { keys: [] }).keys.length}/${MAX_PER_DAY}件）`); return; }
  const token = await accessToken();
  if (!token) { console.log("X：まだ設定されていません"); return; }
  const photoDir = config.photoDir || join(REPO, "..", "photos");
  const { photoFile } = await import("./news/photos.mjs");
  const day = (state.days[today] ||= { keys: [] });
  for (const t of due) {
    let mediaId = null;
    const file = t.photo ? photoFile(t.photo, photoDir) : null; // 規約に合うと目視で選んだ写真だけ（news/photos.mjs の SAFE）
    if (file && existsSync(file)) { try { mediaId = await upload(token, file); } catch (e) { log(`X：${e.message}（写真なしで出します）`); } }
    try {
      const id = await createPost(token, t.text, mediaId);
      day.keys.push(t.key);
      if (t.kind === "diary" && /^【新人】/.test(t.text)) (day.introduced ||= []).push(t.who);
      writeFileSync(STATE, JSON.stringify(state, null, 1));
      log(`X：投稿しました（${t.kind}${mediaId ? "・写真あり" : ""}）：${t.text.split("\n")[0]}　id ${id}`);
    } catch (e) { log(`X：止まりました：${e.message}`); process.exitCode = 1; break; }
  }
}
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main().catch((e) => { log("X：止まりました：" + e.message); process.exitCode = 1; });
