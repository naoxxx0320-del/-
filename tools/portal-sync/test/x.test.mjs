import test from "node:test";
import assert from "node:assert/strict";
import { weightedLength, fitTweet, hasUrl, shiftTweet, vacancyTweet, offerTweet, diaryTweet, dueTweets, MAX_PER_DAY } from "../src/x-post.mjs";
import { authorizeUrl, REDIRECT, SCOPES } from "../src/x-auth.mjs";

const H = (h, m = 0) => h * 60 + m;

test("X の文字数：日本語は2、英数字は1。280 に収める（最後のタグの行は残す）", () => {
  assert.equal(weightedLength("abc"), 3);
  assert.equal(weightedLength("亀戸"), 4);
  const long = ["見出し", ...Array.from({ length: 40 }, (_, i) => `・行${i}のテキストです`), "#亀戸"].join("\n");
  const t = fitTweet(long);
  assert.ok(weightedLength(t) <= 280);
  assert.ok(t.endsWith("#亀戸"));
});

test("URL は入れない（料金が高い）", () => {
  assert.equal(hasUrl("ご予約は https://aroma-daiamond.com から"), true);
  assert.equal(hasUrl("ご予約お待ちしております"), false);
});

test("本日の出勤・空き・割引・写メ日記の文", () => {
  const s = shiftTweet({ today: "2026-12-14", shifts: [{ name: "めぐみ", start: H(19), end: H(25) }, { name: "ここあ", start: H(12), end: H(20) }] });
  assert.match(s.text, /【本日の出勤】12\/14\(月\)/);
  assert.match(s.text, /めぐみさん 19:00〜翌1:00/);
  assert.equal(s.photo, "めぐみ");
  assert.ok(weightedLength(s.text) <= 280);
  const v = vacancyTweet({ today: "2026-12-14", windows: [{ name: "ここあ", start: H(15, 40), end: H(20) }], slot: 15 });
  assert.match(v.text, /ここあさん 15:40〜20:00/);
  const p = offerTweet({ today: "2026-12-14", offer: { amount: 4000 }, promo: true });
  assert.match(p.text, /本日12\/14限定】全コース4,000円OFF/);
  assert.match(p.text, /指名料\/オプション\/延長は対象外/);
  const o = offerTweet({ today: "2026-12-14", offer: { id: "hayawari", name: "早割", badge: "毎日 10:00〜17:00", amount: 2000, target: "どなたでも", courses: "全コース" } });
  assert.match(o.text, /【早割】毎日 10:00〜17:00 2,000円OFF/);
  const d = diaryTweet({ diary: { id: "1", disp: "めぐみ", text: "はじめまして\nよろしくお願いします\nhttps://example.com" }, isNew: true });
  assert.match(d.text, /【新人】めぐみさんが入店しました/);
  assert.equal(hasUrl(d.text), false);
  for (const t of [s, v, p, o, d]) assert.equal(hasUrl(t.text), false);
});

test("1日の上限と順番：本日限定 → 出勤（11時〜）→ 空き → いつもの割引（13時〜）→ 写メ日記（14時〜）", () => {
  const mk = (kind, key) => ({ kind, key, text: kind });
  const all = { shiftT: mk("shift", "shift:d"), vacancyT: mk("vacancy", "vacancy:d:15"), promoT: mk("promo", "promo:d"), offerT: mk("offer", "offer:d:x"), diaryT: mk("diary", "diary:1") };
  assert.deepEqual(dueTweets({ nowMin: H(10), state: { days: {} }, today: "d", ...all }).map((t) => t.kind), ["promo", "vacancy"]);
  assert.deepEqual(dueTweets({ nowMin: H(15), state: { days: {} }, today: "d", ...all }).map((t) => t.kind), ["promo", "shift", "vacancy", "offer", "diary"]);
  const full = { days: { d: { keys: Array.from({ length: MAX_PER_DAY }, (_, i) => `k${i}`) } } };
  assert.deepEqual(dueTweets({ nowMin: H(15), state: full, today: "d", ...all }), []);
  const posted = { days: { d: { keys: ["shift:d", "promo:d"] } } };
  assert.deepEqual(dueTweets({ nowMin: H(15), state: posted, today: "d", ...all }).map((t) => t.kind), ["vacancy", "diary"]);
});

test("ログインの URL：127.0.0.1 の受け取り先・投稿と写真と更新用の鍵の権限・S256", () => {
  const u = new URL(authorizeUrl({ clientId: "abc", state: "s", challenge: "c" }));
  assert.equal(u.searchParams.get("redirect_uri"), REDIRECT);
  assert.match(REDIRECT, /^http:\/\/127\.0\.0\.1:/);
  assert.equal(u.searchParams.get("scope"), SCOPES);
  for (const sc of ["tweet.write", "media", "offline.access", "users.read"]) assert.ok(SCOPES.split(" ").includes(sc));
  assert.equal(u.searchParams.get("code_challenge_method"), "S256");
});
