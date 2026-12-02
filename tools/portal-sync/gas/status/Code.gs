/**
 * 自動化の状況（管理画面）— Google Apps Script
 *
 * 1つのプロジェクトを、2つのウェブアプリとして公開する：
 *   ① 受け取り用：「次のユーザーとして実行＝自分」「アクセスできるユーザー＝全員」
 *       Mac が毎時、状況を POST する。合言葉（スクリプト プロパティ STATUS_TOKEN）が合わなければ受け取らない。
 *       この URL を開いても状況は見えない（下の doGet が本人以外には何も出さない）。
 *   ② 見る用：「次のユーザーとして実行＝自分」「アクセスできるユーザー＝自分のみ」
 *       お店の Google アカウントでログインした本人だけが開ける。スマホのホーム画面に追加して使う。
 *
 * 守ること：合言葉はコードに書かない（スクリプト プロパティにだけ置く）。お客様の情報は受け取らない・出さない。
 *
 * 止まったことの知らせ（2026-12-02 追加）：Mac は5分ごとに「生きている合図」（時刻・電源・作業用ブラウザの状態だけ）を送る。
 *   checkStale を10分ごとに動かし、合図が15分届かない／電源コードが抜けている／自動実行が2時間終わっていない、のとき
 *   このプロジェクトの持ち主（オーナー本人）の Gmail にメールする。同じ出来事は1回だけ。直ったら「戻りました」も1回送る。
 *   最初に1回だけ、エディタで setupTriggers を実行して許可してください（10分ごとの実行が登録されます）。
 */
var PROP = PropertiesService.getScriptProperties();
var CHUNK = 8000;

function doPost(e) {
  var body;
  try { body = JSON.parse(e.postData.contents); } catch (x) { return json_({ ok: false, error: "形式が違います" }); }
  var token = PROP.getProperty("STATUS_TOKEN");
  if (!token || token.length < 32 || typeof body.token !== "string" || !safeEq_(body.token, token)) return json_({ ok: false, error: "合言葉が違います" });
  if (body.beat) {
    var b = body.beat || {};
    PROP.setProperty("BEAT", JSON.stringify({ at: Date.now(), ac: b.ac === true ? true : b.ac === false ? false : null, battery: typeof b.battery === "number" ? b.battery : null, browserOk: !!b.browserOk, lastRunAt: Number(b.lastRunAt) || null, lastEndAt: Number(b.lastEndAt) || null }));
    return json_({ ok: true });
  }
  var s = JSON.stringify(body.status || {});
  if (s.length > 400000) return json_({ ok: false, error: "大きすぎます" });
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try { save_(s); } finally { lock.releaseLock(); }
  return json_({ ok: true });
}

function doGet() {
  var me = Session.getActiveUser().getEmail();
  var owner = Session.getEffectiveUser().getEmail();
  if (!me || me !== owner) {
    return HtmlService.createHtmlOutput('<p style="font-family:sans-serif;padding:24px">このページは、お店の Google アカウントでログインした本人だけが見られます。「見る用」の URL を開いてください。</p>');
  }
  var t = HtmlService.createTemplateFromFile("page");
  t.data = (load_() || "null").replace(/</g, "\\u003c");
  t.beat = (PROP.getProperty("BEAT") || "null").replace(/</g, "\\u003c");
  return t.evaluate()
    .setTitle("自動化の状況")
    .addMetaTag("viewport", "width=device-width, initial-scale=1");
}

/** 10分ごと：止まっていないかを確かめて、オーナー本人にメールする */
function checkStale() {
  var owner = Session.getEffectiveUser().getEmail();
  if (!owner) return;
  var beat = JSON.parse(PROP.getProperty("BEAT") || "null");
  var now = Date.now();
  var problems = [];
  if (!beat || now - beat.at > 15 * 60000) problems.push("mac:Mac から合図が " + (beat ? Math.round((now - beat.at) / 60000) + "分" : "一度も") + "届いていません。Mac が止まっているか、スリープ・電池切れ・ネットの切断の可能性があります。");
  else {
    if (beat.ac === false) problems.push("power:Mac の電源コードが抜けています（電池 " + (beat.battery == null ? "?" : beat.battery) + "%）。このままだと電池が切れて自動実行が止まります。");
    if (!beat.browserOk) problems.push("browser:作業用ブラウザが閉じています。");
    if (beat.lastEndAt && now - beat.lastEndAt > 2 * 3600000) problems.push("auto:毎時の自動実行が2時間以上終わっていません。");
  }
  var sent = JSON.parse(PROP.getProperty("ALERTED") || "{}");
  var keys = {};
  problems.forEach(function (p) { var k = p.split(":")[0]; keys[k] = true; if (!sent[k]) { MailApp.sendEmail(owner, "【自動化の状況】止まっている可能性があります", p.slice(k.length + 1) + "\n\n管理画面（見る用の URL）で状況を確かめてください。"); sent[k] = now; } });
  Object.keys(sent).forEach(function (k) { if (!keys[k]) { MailApp.sendEmail(owner, "【自動化の状況】戻りました", ({ mac: "Mac からの合図", power: "Mac の電源", browser: "作業用ブラウザ", auto: "毎時の自動実行" }[k] || k) + "が元に戻りました。"); delete sent[k]; } });
  PROP.setProperty("ALERTED", JSON.stringify(sent));
}

/** 最初に1回だけエディタで実行：checkStale を10分ごとに動かす登録をする（すでにあれば作り直す） */
function setupTriggers() {
  ScriptApp.getProjectTriggers().forEach(function (t) { if (t.getHandlerFunction() === "checkStale") ScriptApp.deleteTrigger(t); });
  ScriptApp.newTrigger("checkStale").timeBased().everyMinutes(10).create();
}

function save_(s) {
  var b64 = Utilities.base64Encode(Utilities.gzip(Utilities.newBlob(s, "application/json")).getBytes());
  var props = {}, n = Math.ceil(b64.length / CHUNK);
  for (var i = 0; i < n; i++) props["S_" + i] = b64.slice(i * CHUNK, (i + 1) * CHUNK);
  props.S_N = String(n);
  props.S_AT = String(Date.now());
  var old = Number(PROP.getProperty("S_N") || 0);
  PROP.setProperties(props, false);
  for (var j = n; j < old; j++) PROP.deleteProperty("S_" + j);
}

function load_() {
  var n = Number(PROP.getProperty("S_N") || 0);
  if (!n) return null;
  var b64 = "";
  for (var i = 0; i < n; i++) b64 += PROP.getProperty("S_" + i) || "";
  try {
    var blob = Utilities.newBlob(Utilities.base64Decode(b64), "application/x-gzip");
    return Utilities.ungzip(blob).getDataAsString("UTF-8");
  } catch (x) { return null; }
}

function safeEq_(a, b) {
  if (a.length !== b.length) return false;
  var r = 0;
  for (var i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}

function json_(o) {
  return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);
}
