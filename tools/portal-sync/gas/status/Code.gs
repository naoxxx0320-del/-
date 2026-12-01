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
 */
var PROP = PropertiesService.getScriptProperties();
var CHUNK = 8000;

function doPost(e) {
  var body;
  try { body = JSON.parse(e.postData.contents); } catch (x) { return json_({ ok: false, error: "形式が違います" }); }
  var token = PROP.getProperty("STATUS_TOKEN");
  if (!token || token.length < 32 || typeof body.token !== "string" || !safeEq_(body.token, token)) return json_({ ok: false, error: "合言葉が違います" });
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
  return t.evaluate()
    .setTitle("自動化の状況")
    .addMetaTag("viewport", "width=device-width, initial-scale=1");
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
