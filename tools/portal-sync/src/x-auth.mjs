#!/usr/bin/env node
// X（旧Twitter）：お店のアカウントで「このアプリに投稿を許可」して、更新用の鍵をキーチェーンに保存する（最初の1回と、切れたとき）。
// 「X（旧Twitter）の自動投稿を設定.command」から呼ばれる。OAuth 2.0（Authorization Code ＋ PKCE）。
// Client ID・Client Secret は、先にキーチェーン portal-sync-x-client・portal-sync-x-secret に入っていること。
// 受け取り先：http://127.0.0.1:8735/callback（X の開発者画面のアプリの Callback URI に同じものを登録しておく）。
// 鍵は表示・記録しない。
import { createServer } from "node:http";
import { randomBytes, createHash } from "node:crypto";
import { spawnSync } from "node:child_process";

export const PORT = 8735;
export const REDIRECT = `http://127.0.0.1:${PORT}/callback`;
export const SCOPES = "tweet.read tweet.write users.read media offline.access";
const kc = (s) => { const r = spawnSync("/usr/bin/security", ["find-generic-password", "-s", s, "-w"], { encoding: "utf8" }); return r.status === 0 ? r.stdout.replace(/\n$/, "") : null; };
const kcSave = (s, v) => spawnSync("/usr/bin/security", ["add-generic-password", "-U", "-s", s, "-a", "x", "-w", v], { encoding: "utf8" }).status === 0;
const b64url = (buf) => buf.toString("base64url");

export function authorizeUrl({ clientId, state, challenge }) {
  const q = new URLSearchParams({ response_type: "code", client_id: clientId, redirect_uri: REDIRECT, scope: SCOPES, state, code_challenge: challenge, code_challenge_method: "S256" });
  return `https://x.com/i/oauth2/authorize?${q.toString().replace(/\+/g, "%20")}`;
}

async function main() {
  const clientId = kc("portal-sync-x-client"), secret = kc("portal-sync-x-secret");
  if (!clientId) throw new Error("Client ID がキーチェーンにありません（設定の .command からやり直してください）");
  const verifier = b64url(randomBytes(48));
  const challenge = b64url(createHash("sha256").update(verifier).digest());
  const state = b64url(randomBytes(16));
  const code = await new Promise((resolve, reject) => {
    const srv = createServer((req, res) => {
      const u = new URL(req.url, REDIRECT);
      if (u.pathname !== "/callback") { res.writeHead(404); res.end(); return; }
      const ok = u.searchParams.get("state") === state && u.searchParams.get("code");
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(ok ? "<p>許可を受け取りました。このタブは閉じてかまいません。</p>" : "<p>許可を受け取れませんでした。もう一度やり直してください。</p>");
      srv.close();
      ok ? resolve(u.searchParams.get("code")) : reject(new Error(`許可されませんでした（${u.searchParams.get("error") || "state が一致しません"}）`));
    });
    srv.listen(PORT, "127.0.0.1", () => {
      console.log("ブラウザで X が開きます。お店のアカウントでログインし、「アプリにアクセスを許可」を押してください。");
      spawnSync("/usr/bin/open", [authorizeUrl({ clientId, state, challenge })]);
    });
    setTimeout(() => { srv.close(); reject(new Error("10分待っても許可が届きませんでした")); }, 10 * 60e3);
  });
  const body = new URLSearchParams({ grant_type: "authorization_code", code, redirect_uri: REDIRECT, code_verifier: verifier, ...(secret ? {} : { client_id: clientId }) });
  const headers = { "Content-Type": "application/x-www-form-urlencoded", ...(secret ? { Authorization: "Basic " + Buffer.from(`${clientId}:${secret}`).toString("base64") } : {}) };
  const res = await fetch("https://api.x.com/2/oauth2/token", { method: "POST", headers, body });
  const j = await res.json().catch(() => ({}));
  if (!res.ok || !j.refresh_token) throw new Error(`鍵を受け取れませんでした（${res.status} ${String(j.error_description || j.error || "").slice(0, 200)}）。アプリの権限に offline.access があるか確かめてください`);
  if (!kcSave("portal-sync-x-refresh", j.refresh_token)) throw new Error("キーチェーンに保存できませんでした");
  const me = await fetch("https://api.x.com/2/users/me", { headers: { Authorization: `Bearer ${j.access_token}` } }).then((r) => r.json()).catch(() => ({}));
  console.log(`保存しました。つながったアカウント：@${(me.data && me.data.username) || "（読めませんでした）"}`);
}
if (process.argv[1] && process.argv[1].endsWith("x-auth.mjs")) main().catch((e) => { console.log("止まりました：" + e.message); process.exitCode = 1; });
