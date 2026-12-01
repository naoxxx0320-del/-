// エステ魂「リアルタイム集客」：メッセージを1件出す（空き時間の告知 src/vacancy.mjs から、11・15・19時の回に呼ぶ）
// オーナーの依頼・エステ魂に電話で確認済み（2026-12-01）。メッセージはお店のトップ・お店一覧にその日だけ表示され、登録者に通知される。
// 通知が届くため出しすぎない：空き時間の告知と同じ回だけ（1日3回まで）。画像は「全メッセージ共通」の設定なので変えない。
// 題名30字・内容300字まで。投稿後、一覧の「表示中の新着メッセージ」に題名が出ているかを確かめる。
const pause = (page, ms) => page.waitForTimeout(ms + Math.floor(Math.random() * 400));
export const RT_LIMITS = { title: 30, body: 300 };

/** 空き時間の告知の文章から、リアルタイム集客向けの短い文章を作る（300字まで・行の区切りで切る） */
export function realtimeText(post) {
  const keep = post.body.split("\n").filter((l) => l.trim() && !/^ご予約・お問い合わせを心より/.test(l));
  let body = "";
  for (const l of [...keep, "ご予約お待ちしております。"]) { if ([...(body + l + "\n")].length > RT_LIMITS.body) break; body += l + "\n"; }
  const title = [...post.title].length > RT_LIMITS.title ? [...post.title].slice(0, RT_LIMITS.title - 1).join("") + "…" : post.title;
  return { title, body: body.trim() };
}

export async function postEstamaRealtime(page, { title, body }) {
  await page.goto("https://estama.jp/admin/guest/realtime/", { waitUntil: "load" }); await pause(page, 2500);
  if (/login/.test(page.url())) throw new Error("エステ魂にログインしていません");
  const shown = async () => page.evaluate(() => document.body.innerText);
  if ((await shown()).includes(title)) return { ok: true, already: true };
  await page.goto("https://estama.jp/admin/guest/realtime/edit/", { waitUntil: "load" }); await pause(page, 2500);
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
  await page.goto("https://estama.jp/admin/guest/realtime/", { waitUntil: "load" }); await pause(page, 2500);
  return { ok: (await shown()).includes(title), already: false };
}
