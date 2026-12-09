// エステ魂「リアルタイム集客」：メッセージを1件出す
//   ・空き時間の告知（src/vacancy.mjs）の11・15・19時の回
//   ・新しい空きが出たとき（src/estama-realtime-watch.mjs、30分ごとに確認。2026-12-03 オーナーの指示「空きが出るたびに出す」）
// オーナーの依頼・エステ魂に電話で確認済み（2026-12-01）。メッセージはお店のトップ・お店一覧にその日だけ表示され、登録者に通知される。
// 通知が届くため出しすぎない：同じ空きは2回出さない・前の投稿から60分あける・1日の上限（既定6回）。画像は「全メッセージ共通」の設定なので変えない。
// 題名30字・内容300字まで。投稿後、一覧の「表示中の新着メッセージ」に題名が出ているかを確かめる。
const pause = (page, ms) => page.waitForTimeout(ms + Math.floor(Math.random() * 400));
export const RT_LIMITS = { title: 30, body: 300 };

/** 出した空きと重ならない空き（＝新しい空き）。同じ人で時間が重なる空きは、時間が経って短くなっただけなので新しくない */
export function newWindows(windows, posted) {
  return (windows || []).filter((w) => !(posted || []).some((p) => p.name === w.name && p.start < w.end && w.start < p.end));
}
export const RT_DEFAULTS = { maxPerDay: 6, gapMin: 60 };
/** 今出すか。day: {count, lastAt(ms), windows:[出した空き]}。理由（why）つきで返す */
export function realtimeDue({ windows, day, nowMs, maxPerDay = RT_DEFAULTS.maxPerDay, gapMin = RT_DEFAULTS.gapMin }) {
  const fresh = newWindows(windows, day && day.windows);
  if (!fresh.length) return { due: false, why: (windows || []).length ? "新しい空きはありません（出した空きと同じ）" : "60分以上の空きがありません" };
  if (((day && day.count) || 0) >= maxPerDay) return { due: false, why: `今日は上限（${maxPerDay}回）まで出しました` };
  if (day && day.lastAt && nowMs - day.lastAt < gapMin * 60e3) return { due: false, why: `前の投稿から${gapMin}分たっていません` };
  return { due: true, fresh };
}
/** 出した記録を足す */
export function recordRealtime(day, windows, nowMs) {
  day.count = (day.count || 0) + 1;
  day.lastAt = nowMs;
  day.windows = [...(day.windows || []), ...(windows || []).map((w) => ({ name: w.name, start: w.start, end: w.end }))];
  return day;
}

/** 空き時間の告知の文章から、リアルタイム集客向けの短い文章を作る（300字まで・行の区切りで切る） */
export function realtimeText(post) {
  const keep = post.body.split("\n").filter((l) => l.trim() && !/^ご予約・お問い合わせを心より/.test(l));
  let body = "";
  for (const l of [...keep, "ご予約お待ちしております。"]) { if ([...(body + l + "\n")].length > RT_LIMITS.body) break; body += l + "\n"; }
  const title = [...post.title].length > RT_LIMITS.title ? [...post.title].slice(0, RT_LIMITS.title - 1).join("") + "…" : post.title;
  return { title, body: body.trim() };
}

/** 画面の文章のうち「表示中のメッセージ」の部分だけ（下の「通知したメッセージの履歴」は含めない）。
 *  履歴まで見ると、前の日に同じ題名で出したものを「表示中」と取り違えて投稿しない（2026-12-09 に発生）。 */
export function shownPart(text) {
  const s = String(text || ""), i = s.indexOf("通知したメッセージの履歴");
  return i >= 0 ? s.slice(0, i) : s;
}

/** base：集客は /admin/guest/realtime（既定）、求人は /admin/job/realtime（同じ形の画面） */
export async function postEstamaRealtime(page, { title, body }, { base = "/admin/guest/realtime" } = {}) {
  const LIST = `https://estama.jp${base}/`, EDIT = `https://estama.jp${base}/edit/`;
  await page.goto(LIST, { waitUntil: "load" }); await pause(page, 2500);
  if (/login/.test(page.url())) throw new Error("エステ魂にログインしていません");
  const shown = async () => shownPart(await page.evaluate(() => document.body.innerText));
  if ((await shown()).includes(title)) return { ok: true, already: true };
  await page.goto(EDIT, { waitUntil: "load" }); await pause(page, 2500);
  const t = page.locator("input[name=title]#PostTitle"), c = page.locator("textarea[name=body]#PostContent");
  if ((await t.count()) !== 1 || (await c.count()) !== 1) throw new Error("リアルタイム集客の入力欄が見つかりません");
  await t.fill(title); await pause(page, 300);
  await c.fill(body); await pause(page, 300);
  const tpl = page.locator("input[name=add_template]#add_template");
  if ((await tpl.count()) && (await tpl.isChecked())) await tpl.uncheck({ force: true });
  const btn = page.locator("a.btn.btn-primary.send-post", { hasText: "投稿する" });
  if ((await btn.count()) !== 1) throw new Error("「投稿する」が見つかりません");
  const res = page.waitForResponse((r) => r.request().method() === "POST" && /estama\.jp\/admin_post\//.test(r.url()), { timeout: 30000 }).catch(() => null);
  await btn.click();
  await res; await pause(page, 3000);
  const err = await page.evaluate(() => [...document.querySelectorAll(".vali_error, .all_vali li")].map((e) => e.textContent.trim()).filter(Boolean).join(" / "));
  if (err) throw new Error(`エステ魂の入力エラー：${err}`);
  await page.goto(LIST, { waitUntil: "load" }); await pause(page, 2500);
  return { ok: (await shown()).includes(title), already: false };
}
