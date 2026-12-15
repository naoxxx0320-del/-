/* =============================================================================
 * 予約管理システム：バックエンド本体（Google Apps Script）
 * -----------------------------------------------------------------------------
 * WEB・LINE・電話の予約を「予約台帳」1本に集約し、重複防止・仮予約TTL・
 * 変更履歴・スタッフ認証（Googleアカウント許可リスト）・公開空き状況（個人情報
 * なし）を提供する。純ロジックは lib.gs を参照（両ファイルを同じGASプロジェクトに
 * 置くとグローバル関数として連結される）。
 *
 * ■ スクリプトプロパティ（プロジェクトの設定 → スクリプト プロパティ）
 *   SHEET_ID              … 予約台帳を置くスプレッドシートID（出勤情報と同じブック推奨）
 *   STAFF_EMAILS          … 管理画面を使えるスタッフのGoogleメール（カンマ区切り）
 *   TENTATIVE_TTL_MIN     … 仮予約の確認期限（分）。既定 30
 *   PROXY_SHARED_SECRET   … LINE署名検証プロキシから受け取る共有シークレット
 *   OWNER_EMAIL           … 店舗通知メール（STORE_EMAIL 未設定時の控え先）
 *   STORE_EMAIL           … 予約控えメールの送り先（例 aromadiamond00@gmail.com）
 *   MAIL_SENDER_NAME      … 送信者表示名。既定 "AROMA DIAMOND"
 *   STORE_TEL             … 文面に載せる電話番号。既定 "09043918013"
 *   PUBLIC_EXEC_URL       … 公開API /exec のURL（確認リンク生成用。未設定なら自動取得）
 *   TEST_MODE             … メール送信ガード。"false" で実送信、それ以外(既定)は送らずログのみ
 *                           ※本番切替は、テスト検証後に明示的に "false" を設定する
 *
 * ■ デプロイ（2つのウェブアプリ）… README 参照
 *   公開API  : 実行=自分 / アクセス=全員         （availability / web_create / line_event）
 *   管理画面 : 実行=アクセスユーザー / アクセス=Googleアカウントを持つ全員（Admin）
 * ========================================================================== */

var LEDGER_SHEET = "予約台帳";
var HISTORY_SHEET = "予約履歴";
var SCHEDULE_SHEET = "出勤情報"; // 既存の出勤シート（空き・出勤内判定に使用）

var HEADER = [
  "予約ID", "経路", "状態", "状態ラベル", "担当者ID", "担当者名",
  "開始(JST)", "終了(JST)", "開始epoch", "終了epoch", "所要分",
  "コース", "料金", "お客様名", "電話", "メール", "LINE_UID",
  "仮予約期限epoch", "確認トークン", "冪等キー", "スタッフメモ",
  "作成日時(JST)", "更新日時(JST)", "最終操作者",
];
var HISTORY_HEADER = ["履歴ID", "日時(JST)", "予約ID", "操作者", "操作", "変更前", "変更後"];

/* ---------- 設定・共通 ---------- */
function props_() {
  return PropertiesService.getScriptProperties();
}
function cfg_(k, def) {
  var v = props_().getProperty(k);
  return v == null || v === "" ? def : v;
}
function sheetId_() {
  var id = cfg_("SHEET_ID", "");
  if (!id) throw new Error("SHEET_ID 未設定です（スクリプトプロパティ）");
  return id;
}
function book_() {
  return SpreadsheetApp.openById(sheetId_());
}
/* 予約台帳・予約履歴など「お客様情報を含むシート」を置くブック。
   LEDGER_SHEET_ID が設定されていればその（共有しない）ファイル、無ければ SHEET_ID と同じ。
   サイト用のデータ（出勤情報・本日の出勤）は公開用の SHEET_ID 側に残す。 */
function ledgerBook_() {
  var id = cfg_("LEDGER_SHEET_ID", "");
  return id ? SpreadsheetApp.openById(id) : book_();
}
function nowMs_() {
  return Date.now();
}
function ttlMin_() {
  return parseInt(cfg_("TENTATIVE_TTL_MIN", "30"), 10) || 30;
}
/* メール送信ガード。安全側の既定＝テストモード（TEST_MODE を明示的に "false"
   にしたときだけ実送信する）。未設定のまま誤って実送信することを防ぐ。 */
function isTestMode_() {
  // 前後の空白・大文字小文字を無視。"false" を明示したときだけ実送信。
  return String(cfg_("TEST_MODE", "true")).trim().toLowerCase() !== "false";
}
function genId_(prefix) {
  return (
    (prefix || "BK") +
    Utilities.formatDate(new Date(), "Asia/Tokyo", "yyyyMMddHHmmss") +
    Math.random().toString(36).slice(2, 6).toUpperCase()
  );
}

/* ---------- シート準備 ---------- */
function ledger_() {
  var b = ledgerBook_();
  var sh = b.getSheetByName(LEDGER_SHEET);
  if (!sh) {
    sh = b.insertSheet(LEDGER_SHEET);
    sh.appendRow(HEADER);
    sh.setFrozenRows(1);
  }
  return sh;
}
function history_() {
  var b = ledgerBook_();
  var sh = b.getSheetByName(HISTORY_SHEET);
  if (!sh) {
    sh = b.insertSheet(HISTORY_SHEET);
    sh.appendRow(HISTORY_HEADER);
    sh.setFrozenRows(1);
  }
  return sh;
}
function colIndex_() {
  var map = {};
  HEADER.forEach(function (h, i) {
    map[h] = i;
  });
  return map;
}

/* 台帳の全行をオブジェクト配列で返す（ヘッダ行を除く）。rowNum も保持。 */
/* セル値を文字列へ。日付型(Date)はJST文字列に（google.script.run はDateを含む
   戻り値をnull化することがあるため、画面に返す値は必ずプリミティブにする）。 */
function cellStr_(v) {
  if (v == null) return "";
  if (Object.prototype.toString.call(v) === "[object Date]") {
    return Utilities.formatDate(v, "Asia/Tokyo", "yyyy/MM/dd HH:mm:ss");
  }
  return String(v);
}

function readLedger_() {
  var sh = ledger_();
  var last = sh.getLastRow();
  if (last < 2) return [];
  var values = sh.getRange(2, 1, last - 1, HEADER.length).getValues();
  var c = colIndex_();
  return values.map(function (r, i) {
    return {
      rowNum: i + 2,
      id: r[c["予約ID"]],
      source: r[c["経路"]],
      status: r[c["状態"]],
      therapistId: r[c["担当者ID"]],
      therapistName: r[c["担当者名"]],
      startAt: Number(r[c["開始epoch"]]) || 0,
      endAt: Number(r[c["終了epoch"]]) || 0,
      durationMin: Number(r[c["所要分"]]) || 0,
      course: r[c["コース"]],
      price: r[c["料金"]],
      customerName: r[c["お客様名"]],
      tel: fixTel_(r[c["電話"]]),
      email: r[c["メール"]],
      lineUserId: r[c["LINE_UID"]],
      tentativeExpireAt: Number(r[c["仮予約期限epoch"]]) || 0,
      confirmToken: r[c["確認トークン"]],
      idempotencyKey: r[c["冪等キー"]],
      staffMemo: r[c["スタッフメモ"]],
      createdAt: cellStr_(r[c["作成日時(JST)"]]),
      updatedAt: cellStr_(r[c["更新日時(JST)"]]),
      updatedBy: r[c["最終操作者"]],
    };
  });
}

/* 電話番号の先頭0を守る。シートは "08012345678" を数値に自動変換して0を落とすため、
   ・読み込み時：0が欠けた9〜10桁の数字（日本の番号は必ず0始まり）に0を補う
   ・書き込み時：先頭に ' を付けて「文字列」として保存（' 自体はセル値に含まれない） */
function fixTel_(v) {
  var s = String(v == null ? "" : v).trim();
  if (/^[1-9]\d{8,9}$/.test(s)) s = "0" + s;
  return s;
}
function telCell_(v) {
  var s = fixTel_(v);
  return s ? "'" + s : "";
}

function objToRow_(o) {
  return [
    o.id, o.source, o.status, STATUS_LABEL[o.status] || o.status,
    o.therapistId, o.therapistName,
    fmtJst(o.startAt), fmtJst(o.endAt), o.startAt, o.endAt, o.durationMin,
    o.course, o.price, o.customerName, telCell_(o.tel), o.email || "", o.lineUserId || "",
    o.tentativeExpireAt || "", o.confirmToken || "", o.idempotencyKey || "", o.staffMemo || "",
    o.createdAt, o.updatedAt, o.updatedBy || "",
  ];
}

function writeRow_(rowNum, o) {
  ledger_().getRange(rowNum, 1, 1, HEADER.length).setValues([objToRow_(o)]);
}
function appendRow_(o) {
  ledger_().appendRow(objToRow_(o));
}

/* 監査履歴を残す（変更前後・操作者）。 */
function logHistory_(bookingId, actor, action, before, after) {
  history_().appendRow([
    genId_("H"),
    Utilities.formatDate(new Date(), "Asia/Tokyo", "yyyy/MM/dd HH:mm:ss"),
    bookingId,
    actor || "",
    action,
    before ? JSON.stringify(before) : "",
    after ? JSON.stringify(after) : "",
  ]);
}

/* ---------- ロック（同時書き込みの直列化） ---------- */
function withLock_(fn) {
  var lock = LockService.getScriptLock();
  lock.waitLock(25 * 1000); // 最大25秒待つ
  try {
    return fn();
  } finally {
    lock.releaseLock();
  }
}

/* ---------- 出勤（空き・出勤内判定） ---------- */
/* 出勤シートを読み込む（見出し行＝「名前」を含む行を自動検出）。
   戻り値: { sh, values, hi(見出し行index), head, c:{列index} } */
function schedSheet_() {
  var sh = book_().getSheetByName(SCHEDULE_SHEET);
  if (!sh) throw new Error("「" + SCHEDULE_SHEET + "」シートが見つかりません。");
  var v = sh.getLastRow() > 0 ? sh.getDataRange().getValues() : [[]];
  var hi = -1;
  for (var i = 0; i < Math.min(v.length, 10); i++) {
    var rowHead = v[i].map(function (x) {
      return String(x).trim();
    });
    if (rowHead.indexOf("名前") >= 0) {
      hi = i;
      break;
    }
  }
  if (hi < 0) throw new Error("「" + SCHEDULE_SHEET + "」シートに「名前」の見出しがありません。");
  var head = v[hi].map(function (x) {
    return String(x).trim();
  });
  var col = function (names) {
    for (var k = 0; k < names.length; k++) {
      var j = head.indexOf(names[k]);
      if (j >= 0) return j;
    }
    return -1;
  };
  var c = {
    date: col(["日付"]),
    label: col(["ラベル"]),
    name: col(["名前"]),
    time: col(["出勤時間", "時間"]),
    start: col(["開始"]),
    end: col(["終了"]),
    status: col(["ステータス"]),
    present: col(["出勤"]),
    kbn: col(["区分"]),
    area: col(["エリア"]),
    guide: col(["案内時刻", "案内時間"]),
    order: col(["並び", "並び順", "表示順"]),
  };
  return { sh: sh, values: v, hi: hi, head: head, c: c };
}
/* 「出勤」列の ✖️ 等（休み）／「区分」列の 申請中・希望休 等（未確定）。サイト側の判定と同じ。 */
function isAbsentMark_(v) {
  return /^(✖️|✖|✗|×|✕|x|欠|欠勤|休|休み|no|false|非表示)$/i.test(String(v == null ? "" : v).trim());
}
function isDraftKbn_(v) {
  return /^(申請|申請中|希望|希望休|未確定|保留|draft|下書き)$/i.test(String(v == null ? "" : v).trim());
}
/* 出勤シートの1行 → 出勤情報。休み・未確定・日付不正なら active=false。 */
function shiftRowInfo_(S, row) {
  var c = S.c;
  var dstr = c.date >= 0 ? dateCell_(row[c.date]) : "";
  var sCell = c.time >= 0 ? timeCell_(row[c.time]) : "";
  // 「開始」「終了」の列に分かれている表（出勤時間は空）にも対応
  if (!sCell && c.start >= 0) sCell = timeCell_(row[c.start]);
  var eCell = c.end >= 0 ? timeCell_(row[c.end]) : "";
  var startLabel = sCell,
    endLabel = eCell;
  var m = String(sCell).match(/(.+?)\s*[〜~\-]\s*(.+)/); // "13:00〜翌2:00" 形式
  if (m) {
    startLabel = m[1];
    endLabel = m[2];
  }
  var sMs = parseJstDateTime(dstr, startLabel);
  var eMs = parseJstDateTime(dstr, endLabel);
  if (sMs != null && eMs != null && eMs <= sMs) eMs += 24 * 3600 * 1000; // 翌表記漏れ対策
  var absent = c.present >= 0 && isAbsentMark_(row[c.present]);
  var draft = c.kbn >= 0 && isDraftKbn_(row[c.kbn]);
  return {
    name: c.name >= 0 ? String(row[c.name]).trim() : "",
    date: dstr,
    dateKey: normDate_(dstr),
    time: sCell + (eCell && !m ? "〜" + eCell : ""),
    startMs: sMs,
    endMs: eMs,
    absent: absent,
    draft: draft,
    active: !absent && !draft && sMs != null && eMs != null,
  };
}

/* (name,dateStr) の勤務レンジ {startMs,endMs}。休み・未確定・未登録なら null。 */
function readShift_(name, dateStr) {
  var S;
  try {
    S = schedSheet_();
  } catch (e) {
    return null;
  }
  var want = normDate_(dateStr);
  for (var i = S.hi + 1; i < S.values.length; i++) {
    var info = shiftRowInfo_(S, S.values[i]);
    if (info.name !== name || info.dateKey !== want) continue;
    if (!info.active) continue;
    return { startMs: info.startMs, endMs: info.endMs };
  }
  return null;
}
/* その日に（誰かの）確定出勤が1件でも登録されているか。
   出勤表が読めない・未入力の日は false（＝出勤チェックをしない＝従来どおり受け付ける）。 */
function dayHasShifts_(dateStr) {
  var S;
  try {
    S = schedSheet_();
  } catch (e) {
    return false;
  }
  var want = normDate_(dateStr);
  for (var i = S.hi + 1; i < S.values.length; i++) {
    var info = shiftRowInfo_(S, S.values[i]);
    if (info.dateKey === want && info.active) return true;
  }
  return false;
}
function dateCell_(dv) {
  return Object.prototype.toString.call(dv) === "[object Date]"
    ? Utilities.formatDate(dv, "Asia/Tokyo", "yyyy/M/d")
    : String(dv).trim();
}
function timeCell_(tv) {
  return Object.prototype.toString.call(tv) === "[object Date]"
    ? Utilities.formatDate(tv, "Asia/Tokyo", "H:mm")
    : String(tv).trim();
}
function normDate_(s) {
  var m = String(s || "").match(/(\d{4})\/(\d{1,2})\/(\d{1,2})/);
  return m ? +m[1] * 10000 + +m[2] * 100 + +m[3] : "";
}

/* ---------- 担当者ディレクトリ（安定ID） ----------
   出勤シートに任意の「担当者ID」（または「ID」）列があれば、それを
   “名前が変わっても不変の安定ID”として採用する。無ければ従来どおり名前をIDに使う。
   これにより、改名や表記ゆれがあっても予約と担当者の紐付けが壊れない。
   戻り値: { list:[{id,name}], byName:{<name>:<id>} }（名前で重複排除）。 */
function therapistDirectory_() {
  var out = { list: [], byName: {} };
  try {
    var S = schedSheet_();
    var v = S.values;
    var head = S.head;
    var ni = head.indexOf("名前");
    var idi = head.indexOf("担当者ID");
    if (idi < 0) idi = head.indexOf("ID");
    var seen = {};
    for (var i = S.hi + 1; i < v.length; i++) {
      var nm = ni >= 0 ? String(v[i][ni]).trim() : "";
      if (!nm || seen[nm]) continue;
      var id = idi >= 0 ? String(v[i][idi]).trim() : "";
      if (!id) id = nm; // ID列が空なら名前を安定キーに（従来互換）
      seen[nm] = 1;
      out.list.push({ id: id, name: nm });
      out.byName[nm] = id;
    }
  } catch (err) {}
  return out;
}

/* 名前（または既存ID）→ 安定ID。マッピングが無ければそのまま返す。 */
function resolveTherapistId_(nameOrId) {
  if (!nameOrId) return "";
  var dir = therapistDirectory_();
  return dir.byName[nameOrId] || nameOrId;
}

/* ---------- コア操作 ---------- */
// WEB・LINE予約は、今から何分後以降の開始だけ受け付けるか（サイト・LINEの時間選択と同じ30分）
var MIN_LEAD_MIN_ = 30;
/* 予約を作成する（WEB/LINE/電話 共通）。
 * payload: {source, therapistId?, therapistName, dateStr, timeLabel, course,
 *           price, customerName, tel?, email?, lineUserId?, idempotencyKey?,
 *           asConfirmed?(電話など確認済みは直接確定), staffEmail?}
 * 戻り値: {ok, id, status, duplicated?} / 失敗時 {ok:false, reason}
 * すべてロック内で冪等・重複・出勤内判定を行う。 */
function createBooking(payload) {
  var toNotify = null; // 送信はロック解放後（予約ロックを長引かせない）
  var result = withLock_(function () {
    var p = payload || {};
    if (!p.therapistName && !p.therapistId)
      return { ok: false, reason: "担当者が未指定です。" };
    // 安定IDに正規化する。
    //  ・管理画面が名前と異なる明示IDを渡した場合はそれを尊重（同名担当の区別）。
    //  ・WEB/LINE は名前のみ送るため、出勤シートの「担当者ID」列で名前→安定IDに解決。
    //  ・ID列が無ければ名前がそのままIDになる（従来互換）。
    var therapistId =
      p.therapistId && p.therapistId !== p.therapistName
        ? p.therapistId
        : resolveTherapistId_(p.therapistName || p.therapistId);
    if (!therapistId) return { ok: false, reason: "担当者が未指定です。" };
    var startMs = parseJstDateTime(p.dateStr, p.timeLabel);
    if (startMs == null) return { ok: false, reason: "日時が不正です。" };
    var dur = courseDurationMin(p.course);
    var endMs = startMs + dur * 60000;

    // 冪等キー（再送・Webhook再送の二重作成防止）
    var idem = makeIdempotencyKey({
      source: p.source,
      therapistId: therapistId,
      therapistName: p.therapistName,
      startMs: startMs,
      tel: p.tel,
      email: p.email,
      lineUserId: p.lineUserId,
      course: p.course,
      idempotencyKey: p.idempotencyKey,
    });
    var rows = readLedger_();
    var dup = rows.filter(function (r) {
      return (
        String(r.idempotencyKey) === String(idem) &&
        ACTIVE_STATUSES.indexOf(r.status) >= 0
      );
    })[0];
    if (dup) return { ok: true, id: dup.id, status: dup.status, duplicated: true };

    // WEB・LINE：過去・開始直前の時刻は受け付けない（画面の表示が古いままでも、ここで必ず断る）。
    // 電話・管理画面からの登録は、店が確認済みのため対象外。
    if ((p.source === SOURCE.WEB || p.source === SOURCE.LINE) && startMs < nowMs_() + MIN_LEAD_MIN_ * 60000) {
      return { ok: false, reason: "開始時刻が過ぎているか、間近のためWEBでは受け付けできません。別の時間をお選びいただくか、お電話でご相談ください。" };
    }

    // 出勤内判定
    var shift = readShift_(p.therapistName, p.dateStr);
    if (shift && !withinShift(startMs, endMs, shift.startMs, shift.endMs)) {
      return { ok: false, reason: "コース終了が出勤時間を超えます。" };
    }
    // WEB・LINE：その日の出勤表に載っていない（休み・未登録）セラピストへの予約は断る。
    // サイトの出勤表示が切り替わるまでの間に、休みの人へ予約が入るのを防ぐため。
    // 出勤表が読めない／その日が未入力の場合は、従来どおり受け付ける。おまかせは対象外。
    var isOmakase = /おまかせ/.test(String(p.therapistName || ""));
    if (
      !shift && !isOmakase &&
      (p.source === SOURCE.WEB || p.source === SOURCE.LINE) &&
      dayHasShifts_(p.dateStr)
    ) {
      return { ok: false, reason: "その日は出勤予定がありません。別の日・セラピストをお選びください。" };
    }

    // 重複判定（同一担当者・占有状態）
    var conflict = findConflict(rows, therapistId, startMs, endMs);
    if (conflict) return { ok: false, reason: "その時間は既に予約が入っています。" };
    // WEB・LINE：管理画面で✖（ご案内不可）にした時間は断る。電話・管理画面からの登録は店の判断なので通す。
    if ((p.source === SOURCE.WEB || p.source === SOURCE.LINE) && slotBlockedHit_(therapistId, startMs, endMs)) {
      return { ok: false, reason: "その時間はご案内できません。別の時間をお選びいただくか、お電話でご相談ください。" };
    }

    var asConfirmed = !!p.asConfirmed;
    var now = nowMs_();
    var nowStr = Utilities.formatDate(new Date(), "Asia/Tokyo", "yyyy/MM/dd HH:mm:ss");
    var o = {
      id: genId_("BK"),
      source: p.source || SOURCE.WEB,
      status: asConfirmed ? STATUS.CONFIRMED : STATUS.TENTATIVE,
      therapistId: therapistId,
      therapistName: p.therapistName,
      startAt: startMs,
      endAt: endMs,
      durationMin: dur,
      course: p.course || "",
      price: p.price || "",
      customerName: p.customerName || "",
      tel: p.tel || "",
      email: p.email || "",
      lineUserId: p.lineUserId || "",
      tentativeExpireAt: asConfirmed ? "" : now + ttlMin_() * 60000,
      confirmToken: asConfirmed ? "" : genId_("T"),
      idempotencyKey: idem,
      staffMemo: p.staffMemo || "",
      createdAt: nowStr,
      updatedAt: nowStr,
      updatedBy: p.staffEmail || p.source || "",
    };
    appendRow_(o);
    logHistory_(o.id, o.updatedBy, "create(" + o.status + ")", null, o);
    toNotify = o;
    return { ok: true, id: o.id, status: o.status, confirmToken: o.confirmToken };
  });
  // 新規作成時の通知（仮予約=確認リンク／確定=確定メール）。重複(再送)時は toNotify=null で送らない。
  if (toNotify) {
    notifyCustomer_(toNotify, toNotify.status === STATUS.TENTATIVE ? "tentative" : "confirmed");
  }
  return result;
}

/* メール確認リンクで確定（期限切れ・キャンセル済みは確定しない）。 */
function confirmByToken(token) {
  var confirmedRow = null;
  var result = withLock_(function () {
    if (!token) return { ok: false, reason: "トークンがありません。" };
    var rows = readLedger_();
    var r = rows.filter(function (x) {
      return String(x.confirmToken) === String(token) && x.confirmToken;
    })[0];
    if (!r) return { ok: false, reason: "予約が見つかりません。" };
    if (r.status === STATUS.CONFIRMED) return { ok: true, id: r.id, already: true };
    if (r.status !== STATUS.TENTATIVE)
      return { ok: false, reason: "この予約は確定できません（" + (STATUS_LABEL[r.status] || r.status) + "）。" };
    if (isTentativeExpired(r, nowMs_())) {
      _setStatus_(r, STATUS.EXPIRED, "system");
      return { ok: false, reason: "確認期限を過ぎたため、枠を解放しました。お手数ですが再度ご予約ください。" };
    }
    // 確定時にも重複を再確認（期限切れ解放後に他予約が入った可能性）
    var conflict = findConflict(rows, r.therapistId, r.startAt, r.endAt, r.id);
    if (conflict) return { ok: false, reason: "その時間は既に予約が入りました。別の時間をお選びください。" };
    _setStatus_(r, STATUS.CONFIRMED, "customer");
    confirmedRow = JSON.parse(JSON.stringify(r));
    return { ok: true, id: r.id };
  });
  if (confirmedRow) notifyCustomer_(confirmedRow, "confirmed");
  return result;
}

/* 状態だけ変える内部ヘルパー（ロック済み前提）。 */
function _setStatus_(r, to, actor) {
  if (!canTransition(r.status, to)) return false;
  var before = JSON.parse(JSON.stringify(r));
  var nowStr = Utilities.formatDate(new Date(), "Asia/Tokyo", "yyyy/MM/dd HH:mm:ss");
  r.status = to;
  r.updatedAt = nowStr;
  r.updatedBy = actor || "";
  if (to !== STATUS.TENTATIVE) {
    r.confirmToken = "";
    r.tentativeExpireAt = "";
  }
  writeRow_(r.rowNum, r);
  logHistory_(r.id, actor, "status:" + before.status + "→" + to, before, r);
  return true;
}

/* 期限切れの仮予約を一括で解放（時間主導トリガーで定期実行）。 */
function expireTentatives() {
  var expiredRows = [];
  var result = withLock_(function () {
    var rows = readLedger_();
    var now = nowMs_();
    rows.forEach(function (r) {
      if (isTentativeExpired(r, now)) {
        _setStatus_(r, STATUS.EXPIRED, "system");
        expiredRows.push(JSON.parse(JSON.stringify(r)));
      }
    });
    return { ok: true, expired: expiredRows.length };
  });
  expiredRows.forEach(function (r) {
    notifyCustomer_(r, "expired");
  });
  return result;
}

/* ---------- メール通知（確認リンク/確定/期限切れ/キャンセル・TEST_MODEでガード） ----------
   ・文面はここに集約（WEB/LINE/電話のどの経路でも同じテンプレート）。
   ・宛先メールが無い予約（電話・LINEなど）は自動スキップ（＝必須にしない）。
   ・TEST_MODE 中は実送信せずログのみ（本番前の検証用）。 */
function senderName_() {
  return cfg_("MAIL_SENDER_NAME", "AROMA DIAMOND");
}
function storeEmail_() {
  return cfg_("STORE_EMAIL", "") || cfg_("OWNER_EMAIL", "");
}
function storeTel_() {
  return cfg_("STORE_TEL", "09043918013");
}
/* 公開API /exec のベースURL（確認リンク用）。未設定なら現デプロイのURLを使う。 */
function publicExecUrl_() {
  var u = cfg_("PUBLIC_EXEC_URL", "");
  if (u) return u;
  try {
    return (ScriptApp.getService().getUrl() || "");
  } catch (e) {
    return "";
  }
}
function confirmUrl_(token) {
  var base = publicExecUrl_();
  if (!base || !token) return "";
  return base + (base.indexOf("?") >= 0 ? "&" : "?") + "action=confirm&token=" + encodeURIComponent(token);
}

/* 予約内容の共通テキスト。 */
/* 照合キー（名前）→ お客様に見せる表示名（名簿の「表示名」。空なら名前のまま）。
   管理画面で表示名だけを変えた人（名前「つばさ」→表示名「ひなた」等）のメールで、
   サイトと違う名前が出ないようにする。読めないときは名前のまま返す。 */
var DISPLAY_NAME_CACHE_ = null;
function displayNameOf_(key) {
  var k = String(key || "").trim();
  if (!k) return "";
  if (!DISPLAY_NAME_CACHE_) {
    DISPLAY_NAME_CACHE_ = {};
    try {
      var P = profileSheet_();
      if (P) {
        var ni = P.head.indexOf("名前"), di = P.head.indexOf("表示名");
        for (var i = P.hi + 1; i < P.values.length && ni >= 0 && di >= 0; i++) {
          var n = String(P.values[i][ni]).trim(), d = String(P.values[i][di]).trim();
          if (n && d) DISPLAY_NAME_CACHE_[n] = d;
        }
      }
    } catch (e) {}
  }
  return DISPLAY_NAME_CACHE_[k] || k;
}

function mailBookingDetail_(r) {
  return [
    "日時: " + fmtJst(r.startAt) + " 〜 " + fmtJst(r.endAt).split(" ")[1],
    "セラピスト: " + displayNameOf_(r.therapistName),
    // 料金は「18,000円」のような文字でも届くため、数字だけを取り出して表示する（以前は ¥NaN になっていた）
    "コース: " + (r.course || "") + (yenNum_(r.price) ? "（¥" + yenNum_(r.price).toLocaleString("en-US") + "）" : ""),
    "お名前: " + (r.customerName || ""),
  ].join("\n");
}

/* 種別→{subject,body}。type: tentative/confirmed/expired/cancelled。 */
/* 予約確定メールに入れる「ご来店時のご案内」。
   スクリプトプロパティ CONFIRM_MAIL_NOTE を設定するとその文面に差し替わる（改行は \n）。
   空白1文字だけを設定すると案内を出さない。 */
var CONFIRM_MAIL_NOTE_DEFAULT_ = [
  "ご予約のお時間になりましたら「なか卯 亀戸店」までお越しください。",
  "到着されましたら「080-4885-5430」までお電話をお願いいたします。",
].join("\n");
function confirmMailNote_() {
  var v = cfg_("CONFIRM_MAIL_NOTE", "");
  if (v === "") return CONFIRM_MAIL_NOTE_DEFAULT_;
  return String(v).replace(/\\n/g, "\n").trim();
}

function mailTemplate_(type, r) {
  var nm = senderName_();
  var tel = storeTel_();
  var detail = mailBookingDetail_(r);
  if (type === "tentative") {
    var url = confirmUrl_(r.confirmToken);
    return {
      subject: "【" + nm + "】ご予約の確認（確定のお手続きをお願いします）",
      body: [
        (r.customerName || "お客様") + " 様",
        "",
        "この度はご予約ありがとうございます。ただいま【仮予約】の状態です。",
        "下記リンクを開くと、ご予約が【確定】します。",
        "",
        "▼ご予約を確定する",
        url || "（確認リンクの発行に失敗しました。お手数ですがお電話ください）",
        "",
        "※リンクの有効期限は発行から " + ttlMin_() + " 分です。期限を過ぎると枠は解放されます。",
        "",
        "▼ご予約内容（仮）",
        detail,
        "",
        "変更・キャンセルはお電話（" + tel + "）までご連絡ください。",
        nm,
      ].join("\n"),
    };
  }
  if (type === "confirmed") {
    return {
      subject: "【" + nm + "】ご予約が確定しました",
      body: [
        (r.customerName || "お客様") + " 様",
        "",
        "ご予約が【確定】しました。ご来店を心よりお待ちしております。",
        "",
        "▼ご予約内容",
        detail,
        "",
      ]
        .concat(confirmMailNote_() ? ["▼ご来店時のご案内", confirmMailNote_(), ""] : [])
        .concat([
        "変更・キャンセルはお電話（" + tel + "）までご連絡ください。",
        nm,
        ])
        .join("\n"),
    };
  }
  if (type === "expired") {
    return {
      subject: "【" + nm + "】仮予約の確認期限が過ぎました",
      body: [
        (r.customerName || "お客様") + " 様",
        "",
        "仮予約の確認期限（" + ttlMin_() + "分）を過ぎたため、枠を解放いたしました。",
        "恐れ入りますが、ご希望の場合は再度ご予約をお願いいたします。",
        "",
        "▼対象のご予約（仮）",
        detail,
        "",
        "お電話（" + tel + "）でも承ります。",
        nm,
      ].join("\n"),
    };
  }
  if (type === "cancelled") {
    return {
      subject: "【" + nm + "】ご予約をキャンセルしました",
      body: [
        (r.customerName || "お客様") + " 様",
        "",
        "下記のご予約をキャンセルいたしました。またのご利用をお待ちしております。",
        "",
        "▼キャンセルしたご予約",
        detail,
        "",
        "お心当たりがない場合はお電話（" + tel + "）までご連絡ください。",
        nm,
      ].join("\n"),
    };
  }
  return null;
}

/* 1通送信（TEST_MODE中はログのみ・宛先なしはスキップ）。 */
function sendMail_(to, subject, body, opt) {
  if (!to) {
    Logger.log("[mail skip:宛先なし] " + subject);
    return false;
  }
  if (isTestMode_()) {
    // opt.noLogBody：本文（お客様の記入内容）をログに残さない
    Logger.log("[TEST_MODE 送信抑止] to=" + to + " / " + subject + (opt && opt.noLogBody ? "" : "\n" + body));
    return false;
  }
  try {
    GmailApp.sendEmail(to, subject, body, { name: senderName_() });
    return true;
  } catch (e) {
    Logger.log("mail error: " + e);
    return false;
  }
}

/* お客様へ通知＋（新規・確定のみ）店舗へ控え。 */
function notifyCustomer_(r, type) {
  var tpl = mailTemplate_(type, r);
  if (!tpl) return;
  sendMail_(r.email, tpl.subject, tpl.body);
  var store = storeEmail_();
  if (store && (type === "tentative" || type === "confirmed")) {
    sendMail_(
      store,
      "[控え]" + tpl.subject + "（" + (r.therapistName || "") + "）",
      mailBookingDetail_(r) + "\n経路: " + (r.source || "") + "\n状態: " + (STATUS_LABEL[r.status] || r.status) + "\nID: " + (r.id || "")
    );
  }
}

/* ---------- スタッフ認証 ---------- */
function currentStaffEmail_() {
  // 管理デプロイ（実行=アクセスユーザー）では訪問者のメールが取れる
  var e = "";
  try {
    e = Session.getActiveUser().getEmail() || "";
  } catch (err) {
    e = "";
  }
  return e;
}
function staffAllowed_(email) {
  var list = cfg_("STAFF_EMAILS", "")
    .split(",")
    .map(function (s) {
      return s.trim().toLowerCase();
    })
    .filter(Boolean);
  return !!email && list.indexOf(email.toLowerCase()) >= 0;
}
function requireStaff_() {
  var e = currentStaffEmail_();
  if (!staffAllowed_(e)) {
    throw new Error("権限がありません（ログイン中: " + (e || "不明") + "）。管理者に連絡してください。");
  }
  return e;
}

/* ---------- 管理画面から呼ぶAPI（google.script.run）。すべて要スタッフ認証 ---------- */
function adminWhoAmI() {
  return { email: currentStaffEmail_(), allowed: staffAllowed_(currentStaffEmail_()) };
}

/* 電話番号を数字だけに正規化（"090-1234-5678" と "09012345678" を同一視）。 */
function normTel_(s) {
  return String(s == null ? "" : s).replace(/[^0-9]/g, "");
}

/* 電話番号ごとのリピーター情報を作る。
   有効予約（確定・仮予約／キャンセル・期限切れは除外）を日付順に並べ、
   各予約IDが「何回目か(visitNo)」と「その番号の総来店数(visitCount)」を返す。
   戻り値: { <予約ID>: {visitNo, visitCount} }（電話が無い予約は含まれない）。 */
function visitInfoMap_(rows) {
  var byTel = {};
  rows.forEach(function (r) {
    if (ACTIVE_STATUSES.indexOf(r.status) < 0) return; // 来店とみなす状態のみ
    var tel = normTel_(r.tel);
    if (!tel) return;
    (byTel[tel] = byTel[tel] || []).push({ id: r.id, startAt: Number(r.startAt) || 0 });
  });
  var info = {};
  Object.keys(byTel).forEach(function (tel) {
    var arr = byTel[tel].sort(function (a, b) {
      return a.startAt - b.startAt;
    });
    arr.forEach(function (x, i) {
      info[x.id] = { visitNo: i + 1, visitCount: arr.length };
    });
  });
  return info;
}

/* 日付(dateStr "2026/10/5")と絞り込みで一覧取得。 */
function adminList(params) {
  requireStaff_();
  var p = params || {};
  var want = p.dateStr ? normDate_(p.dateStr) : null;
  var rows = readLedger_();
  var vinfo = visitInfoMap_(rows); // 全履歴からリピーター回数を算出
  var st = {};
  try { st = settlements_(); } catch (e) {} // 精算済みの表示用（失敗しても一覧は出す）
  var minfo = memberInfoMap_(rows); // 来店ランク・会員番号（直近6か月の精算済み来店）
  var out = rows
    .filter(function (r) {
      if (want && normDate_(fmtJst(r.startAt)) !== want) return false;
      if (p.therapistId && String(r.therapistId) !== String(p.therapistId)) return false;
      if (p.status && r.status !== p.status) return false;
      if (p.source && r.source !== p.source) return false;
      return true;
    })
    .sort(function (a, b) {
      return a.startAt - b.startAt;
    })
    .map(function (r) {
      var vi = vinfo[r.id] || {};
      return {
        id: r.id, source: r.source, status: r.status, statusLabel: STATUS_LABEL[r.status],
        therapistId: r.therapistId, therapistName: r.therapistName,
        start: fmtJst(r.startAt), end: fmtJst(r.endAt), durationMin: r.durationMin,
        course: r.course, price: r.price, customerName: r.customerName,
        tel: r.tel, email: r.email, lineUserId: r.lineUserId,
        staffMemo: r.staffMemo, updatedAt: r.updatedAt, updatedBy: r.updatedBy,
        visitNo: vi.visitNo || null, visitCount: vi.visitCount || null,
        settled: st[String(r.id)] ? { total: yenNum_(st[String(r.id)]["お支払い合計"]), back: yenNum_(st[String(r.id)]["バック"]) } : null,
        member: minfo[r.id] || null,
      };
    });
  return jsonSafe_({ ok: true, rows: out });
}

/* タイムテーブル（担当者×時間グリッド）用データを一括取得。
   その日に出勤 or 予約がある担当者だけを列にする。個人情報は管理画面内のみ。 */
function adminTimetable(dateStr) {
  requireStaff_();
  var openMin = parseInt(cfg_("GRID_OPEN_MIN", "600"), 10) || 600; // 10:00
  var closeMin = parseInt(cfg_("GRID_CLOSE_MIN", "1740"), 10) || 1740; // 翌5:00
  var step = parseInt(cfg_("GRID_STEP_MIN", "30"), 10) || 30;
  var want = normDate_(dateStr);

  var allRows = readLedger_();
  var vinfo = visitInfoMap_(allRows); // 全履歴からリピーター回数を算出
  var rows = allRows.filter(function (r) {
    return ACTIVE_STATUSES.indexOf(r.status) >= 0 && normDate_(fmtJst(r.startAt)) === want;
  });
  var bookings = rows.map(function (r) {
    var vi = vinfo[r.id] || {};
    return {
      id: r.id, therapistId: r.therapistId, therapistName: r.therapistName,
      status: r.status, statusLabel: STATUS_LABEL[r.status], source: r.source,
      course: r.course, customerName: r.customerName, price: r.price,
      tel: r.tel, email: r.email,
      start: fmtJst(r.startAt), end: fmtJst(r.endAt),
      startMin: minutesFromDate(r.startAt, dateStr), endMin: minutesFromDate(r.endAt, dateStr),
      visitNo: vi.visitNo || null, visitCount: vi.visitCount || null,
    };
  });

  var all = adminTherapists().therapists; // [{id,name}]（出勤シートの全名）
  var bookedIds = {};
  bookings.forEach(function (b) {
    bookedIds[String(b.therapistId)] = 1;
  });
  var therapists = [];
  var blocks = readSlotBlocks_(dateStr), prep = prepMin_(), nowMin = minutesFromDate(nowMs_(), dateStr);
  all.forEach(function (t) {
    var sh = readShift_(t.name, dateStr);
    var worksToday = !!sh || bookedIds[String(t.id)];
    if (!worksToday) return; // その日に出勤も予約も無い人は列に出さない
    var sMin = sh ? minutesFromDate(sh.startMs, dateStr) : null, eMin = sh ? minutesFromDate(sh.endMs, dateStr) : null;
    // ○✖：予約（と前後の準備時間）は自動で✖、手動の✖はプロパティから。出勤が無い日は枠なし
    var states = sh ? slotStates({ startMin: sMin, endMin: eMin, step: step, busy: busyMinOf_(allRows, t.id, dateStr), prepMin: prep, blocked: blocks[String(t.id)] || [], nowMin: nowMin }) : [];
    therapists.push({
      id: t.id, name: t.name,
      shiftStartMin: sMin,
      shiftEndMin: eMin,
      slots: states,
      full: isFullSlots(states),
      ended: states.length > 0 && states.every(function (x) { return x.past; }),
    });
  });

  return jsonSafe_({ ok: true, openMin: openMin, closeMin: closeMin, step: step, prepMin: prep, nowMin: nowMin, therapists: therapists, bookings: bookings });
}

/* ===================== ○✖（30分ごとの空き管理） =====================
   管理画面のタイムテーブルで、担当者ごと・30分ごとに ○（空き）／✖（ご案内不可）を付ける。
   ・予約の時間と前後の準備時間（スクリプトプロパティ PREP_MIN、既定20分）は自動で✖（台帳から毎回計算する。保存しない）
   ・手動の✖はスクリプトプロパティ「SLOTX_YYYYMMDD」に {担当者ID:[枠の開始分]} で保存する（予約台帳・出勤シートは変えない）
     枠の開始分はタイムテーブルの日付の0:00から数える（翌1:00＝1500）。7日より前の日の分は自動で消す。
   ・手動の✖は公開の空き状況（busy の st:"blocked"）に入る → WEB予約の画面・サイト・Mac の自動化がすべて「空きなし」として扱う
   ・WEB/LINE の新規予約は手動の✖に重なると断る（電話・管理画面からの登録は店の判断なので通す）
   ・まだ終わっていない枠がすべて✖ → 「満了」（管理画面に表示し、公開の空き状況の full に名前を入れる → サイトは「満員」） */
var SLOTX_PREFIX_ = "SLOTX_";
function prepMin_() {
  var n = parseInt(cfg_("PREP_MIN", "20"), 10);
  return isFinite(n) && n >= 0 ? n : 20;
}
function slotStep_() {
  return parseInt(cfg_("GRID_STEP_MIN", "30"), 10) || 30;
}
/* その日の手動の✖ {担当者ID:[枠の開始分]}。 */
function readSlotBlocks_(dateStr) {
  var k = normDate_(dateStr);
  if (k === "") return {};
  var raw = props_().getProperty(SLOTX_PREFIX_ + k);
  if (!raw) return {};
  try {
    var j = JSON.parse(raw);
    return j && typeof j === "object" ? j : {};
  } catch (e) {
    return {};
  }
}
function writeSlotBlocks_(dateStr, obj) {
  var k = normDate_(dateStr);
  if (k === "") throw new Error("日付が不正です。");
  var clean = {};
  Object.keys(obj || {}).forEach(function (id) {
    if (obj[id] && obj[id].length) clean[id] = obj[id];
  });
  if (Object.keys(clean).length) props_().setProperty(SLOTX_PREFIX_ + k, JSON.stringify(clean));
  else props_().deleteProperty(SLOTX_PREFIX_ + k);
  pruneSlotBlocks_();
}
/* 7日より前の日の✖を消す（スクリプトプロパティの容量のため）。 */
function pruneSlotBlocks_() {
  var P = props_();
  if (typeof P.getKeys !== "function") return;
  var limit = normDate_(bizDateOf(nowMs_() - 7 * 86400000));
  P.getKeys().forEach(function (key) {
    if (key.indexOf(SLOTX_PREFIX_) !== 0) return;
    var d = +key.slice(SLOTX_PREFIX_.length);
    if (d && d < limit) P.deleteProperty(key);
  });
}
/* 担当者の予約（占有状態）を、その日0:00基準の分 [{s,e}] にする。 */
function busyMinOf_(rows, therapistId, dateStr) {
  return rows
    .filter(function (r) {
      return String(r.therapistId) === String(therapistId) && ACTIVE_STATUSES.indexOf(r.status) >= 0;
    })
    .map(function (r) {
      return { s: minutesFromDate(Number(r.startAt), dateStr), e: minutesFromDate(Number(r.endAt), dateStr) };
    })
    .filter(function (b) {
      return b.s != null && b.e != null;
    });
}
/* [startMs,endMs) が手動の✖に重なるか（その営業日の分を見る）。 */
function slotBlockedHit_(therapistId, startMs, endMs) {
  var step = slotStep_(), seen = {};
  return [bizDateOf(startMs), bizDateOf(endMs - 1)].some(function (d) {
    if (seen[d]) return false;
    seen[d] = 1;
    var base = parseJstDateTime(d, "0:00");
    return blockRanges(readSlotBlocks_(d)[String(therapistId)] || [], step).some(function (r) {
      return rangesOverlap(startMs, endMs, base + r.s * 60000, base + r.e * 60000);
    });
  });
}
/* その日の確定出勤 [{name,startMs,endMs}]（シートを1回だけ読む）。読めなければ []。 */
function dayShifts_(dateStr) {
  var S;
  try {
    S = schedSheet_();
  } catch (e) {
    return [];
  }
  var want = normDate_(dateStr), out = [];
  for (var i = S.hi + 1; i < S.values.length; i++) {
    var info = shiftRowInfo_(S, S.values[i]);
    if (info.dateKey === want && info.active && info.name) out.push({ name: info.name, startMs: info.startMs, endMs: info.endMs });
  }
  return out;
}
/* 公開の空き状況に足すもの：手動の✖の区間（担当者ID・時間だけ）と、満了の人の名前（セラピストの名前だけ。お客様の情報は含まない）。 */
function slotPublic_(dateStr, rows) {
  var step = slotStep_(), blocks = readSlotBlocks_(dateStr), base = parseJstDateTime(dateStr, "0:00");
  var busy = [];
  Object.keys(blocks).forEach(function (id) {
    blockRanges(blocks[id], step).forEach(function (r) {
      busy.push({ th: id, s: base + r.s * 60000, e: base + r.e * 60000, st: "blocked" });
    });
  });
  var full = [];
  var dir = therapistDirectory_(), prep = prepMin_(), nowMin = minutesFromDate(nowMs_(), dateStr);
  dayShifts_(dateStr).forEach(function (sh) {
    var id = String(dir.byName[sh.name] || sh.name);
    var states = slotStates({
      startMin: minutesFromDate(sh.startMs, dateStr), endMin: minutesFromDate(sh.endMs, dateStr), step: step,
      busy: busyMinOf_(rows, id, dateStr), prepMin: prep, blocked: blocks[id] || [], nowMin: nowMin,
    });
    if (isFullSlots(states) && full.indexOf(sh.name) < 0) full.push(sh.name);
  });
  return { busy: busy, full: full };
}
/* 管理画面：○✖を付ける。p: {date:"2026/12/2", therapistId, mins:[枠の開始分], blocked:true(✖)/false(○), wasFull}
   保存後のその日のタイムテーブルを返す。今日の「満了」が変わったら、サイトをすぐ作り直す（「満員」の表示のため）。 */
function adminSlotSet(p) {
  var staff = requireStaff_();
  p = p || {};
  var dateStr = String(p.date || ""), id = String(p.therapistId || "");
  if (normDate_(dateStr) === "" || !id) return { ok: false, reason: "日付または担当者が不正です。" };
  var step = slotStep_();
  var mins = (p.mins || []).map(Number).filter(function (m) {
    return isFinite(m) && m >= 0 && m < 2880 && m % step === 0;
  });
  if (!mins.length) return { ok: false, reason: "枠が選ばれていません。" };
  var ch = withLock_(function () {
    var all = readSlotBlocks_(dateStr);
    var before = (all[id] || []).slice(), set = {};
    before.forEach(function (m) { set[m] = 1; });
    mins.forEach(function (m) {
      if (p.blocked) set[m] = 1;
      else delete set[m];
    });
    all[id] = Object.keys(set).map(Number).sort(function (a, b) { return a - b; });
    writeSlotBlocks_(dateStr, all);
    return { before: before, after: all[id] };
  });
  logHistory_("", staff, "SLOT", { date: dateStr, therapistId: id, blocked: ch.before }, { date: dateStr, therapistId: id, blocked: ch.after });
  var tt = adminTimetable(dateStr);
  var me = (tt.therapists || []).filter(function (t) { return String(t.id) === id; })[0];
  var deploy = { deployed: false, note: "" };
  if (me && !!me.full !== !!p.wasFull && normDate_(dateStr) === normDate_(bizTodayStr_())) deploy = autoDeploy_();
  tt.deployNote = deploy.deployed ? (me.full ? "満了になりました。サイトにも数分で「満員」と出ます。" : "満了を外しました。サイトにも数分で反映されます。") : deploy.note;
  return tt;
}

/* google.script.run はDate等を含む戻り値をnull化することがある。JSON往復で
   確実にプリミティブな素のオブジェクトにしてから返す（画面向けの保険）。 */
function jsonSafe_(o) {
  return JSON.parse(JSON.stringify(o));
}

/* 手動登録（電話/LINEで受けた予約）。asConfirmed=true で直接確定も可。 */
function adminCreate(payload) {
  var staff = requireStaff_();
  var p = payload || {};
  p.source = p.source || SOURCE.PHONE;
  p.staffEmail = staff;
  if (p.asConfirmed == null) p.asConfirmed = true; // スタッフ登録は既定で確定
  return createBooking(p);
}

/* 変更（日時・担当者・コース・連絡先）。重複と出勤内を再確認。失敗時は元を保持。 */
function adminUpdate(id, changes) {
  var staff = requireStaff_();
  return withLock_(function () {
    var rows = readLedger_();
    var r = rows.filter(function (x) {
      return String(x.id) === String(id);
    })[0];
    if (!r) return { ok: false, reason: "予約が見つかりません。" };
    if (r.status === STATUS.CANCELLED || r.status === STATUS.EXPIRED)
      return { ok: false, reason: "この予約は変更できません（" + STATUS_LABEL[r.status] + "）。" };
    var before = JSON.parse(JSON.stringify(r));
    var ch = changes || {};

    var therapistName = ch.therapistName != null ? ch.therapistName : r.therapistName;
    var therapistId = ch.therapistId != null ? ch.therapistId : (ch.therapistName != null ? ch.therapistName : r.therapistId);
    var course = ch.course != null ? ch.course : r.course;
    var dur = courseDurationMin(course);
    var startMs = r.startAt;
    if (ch.dateStr != null && ch.timeLabel != null) {
      var parsed = parseJstDateTime(ch.dateStr, ch.timeLabel);
      if (parsed == null) return { ok: false, reason: "日時が不正です。" };
      startMs = parsed;
    }
    var endMs = startMs + dur * 60000;

    // 出勤内・重複を再確認（自分自身は除外）
    var dstr = fmtJst(startMs).split(" ")[0]; // "YYYY/MM/DD"
    var shift = readShift_(therapistName, dstr);
    if (shift && !withinShift(startMs, endMs, shift.startMs, shift.endMs))
      return { ok: false, reason: "コース終了が出勤時間を超えます。" };
    var conflict = findConflict(rows, therapistId, startMs, endMs, r.id);
    if (conflict) return { ok: false, reason: "変更後の時間が既存予約と重なります。" };

    // ここまで検証OK。元データは before に保持済み → 失敗時は書き込まないので消えない
    r.therapistId = therapistId;
    r.therapistName = therapistName;
    r.course = course;
    r.durationMin = dur;
    r.startAt = startMs;
    r.endAt = endMs;
    if (ch.price != null) r.price = ch.price;
    if (ch.customerName != null) r.customerName = ch.customerName;
    if (ch.tel != null) r.tel = ch.tel;
    if (ch.email != null) r.email = ch.email;
    r.updatedAt = Utilities.formatDate(new Date(), "Asia/Tokyo", "yyyy/MM/dd HH:mm:ss");
    r.updatedBy = staff;
    writeRow_(r.rowNum, r);
    logHistory_(r.id, staff, "update", before, r);
    return { ok: true, id: r.id };
  });
}

/* 確定（電話など確認済みをスタッフが確定）。 */
function adminConfirm(id) {
  var staff = requireStaff_();
  var confirmedRow = null;
  var result = withLock_(function () {
    var rows = readLedger_();
    var r = rows.filter(function (x) {
      return String(x.id) === String(id);
    })[0];
    if (!r) return { ok: false, reason: "予約が見つかりません。" };
    if (r.status === STATUS.CONFIRMED) return { ok: true, id: r.id, already: true };
    if (!canTransition(r.status, STATUS.CONFIRMED))
      return { ok: false, reason: "確定できません（" + STATUS_LABEL[r.status] + "）。" };
    var conflict = findConflict(rows, r.therapistId, r.startAt, r.endAt, r.id);
    if (conflict) return { ok: false, reason: "その時間は既に予約が入っています。" };
    _setStatus_(r, STATUS.CONFIRMED, staff);
    confirmedRow = JSON.parse(JSON.stringify(r));
    return { ok: true, id: r.id };
  });
  if (confirmedRow) notifyCustomer_(confirmedRow, "confirmed");
  return result;
}

/* キャンセル（削除せず履歴として残す）。 */
function adminCancel(id, reason) {
  var staff = requireStaff_();
  var cancelledRow = null;
  var result = withLock_(function () {
    var rows = readLedger_();
    var r = rows.filter(function (x) {
      return String(x.id) === String(id);
    })[0];
    if (!r) return { ok: false, reason: "予約が見つかりません。" };
    if (r.status === STATUS.CANCELLED) return { ok: true, id: r.id, already: true };
    var before = JSON.parse(JSON.stringify(r));
    r.status = STATUS.CANCELLED;
    if (reason) r.staffMemo = (r.staffMemo ? r.staffMemo + " / " : "") + "キャンセル理由:" + reason;
    r.confirmToken = "";
    r.tentativeExpireAt = "";
    r.updatedAt = Utilities.formatDate(new Date(), "Asia/Tokyo", "yyyy/MM/dd HH:mm:ss");
    r.updatedBy = staff;
    writeRow_(r.rowNum, r);
    logHistory_(r.id, staff, "cancel", before, r);
    cancelledRow = JSON.parse(JSON.stringify(r));
    return { ok: true, id: r.id };
  });
  if (cancelledRow) notifyCustomer_(cancelledRow, "cancelled");
  return result;
}

/* スタッフメモ編集。 */
function adminMemo(id, memo) {
  var staff = requireStaff_();
  return withLock_(function () {
    var rows = readLedger_();
    var r = rows.filter(function (x) {
      return String(x.id) === String(id);
    })[0];
    if (!r) return { ok: false, reason: "予約が見つかりません。" };
    var before = JSON.parse(JSON.stringify(r));
    r.staffMemo = memo || "";
    r.updatedAt = Utilities.formatDate(new Date(), "Asia/Tokyo", "yyyy/MM/dd HH:mm:ss");
    r.updatedBy = staff;
    writeRow_(r.rowNum, r);
    logHistory_(r.id, staff, "memo", before, r);
    return { ok: true, id: r.id };
  });
}

/* ---------- 公開エンドポイント（doGet/doPost） ---------- */
function doGet(e) {
  var p = (e && e.parameter) || {};
  if (p.action === "availability") return availabilityResponse_(p);
  if (p.action === "confirm") return confirmPage_(p.token);
  if (p.action === "vip_status") return vipStatusResponse_(p);
  if (p.action === "member_card") return memberCardResponse_(p);
  // それ以外は管理画面（管理デプロイで配信・要ログイン）
  return serveAdmin_();
}

/* WEB予約フォームの補足項目（フリガナ／お支払い／きっかけ／ご希望）を
   スタッフメモ用の1行にまとめる。各項目は長さを制限して保存する。 */
function webMemo_(b) {
  var clip = function (v, n) {
    return String(v == null ? "" : v).replace(/\s+/g, " ").trim().slice(0, n);
  };
  var parts = [];
  if (clip(b.kana, 50)) parts.push("フリガナ:" + clip(b.kana, 50));
  if (clip(b.pay, 30)) parts.push("支払:" + clip(b.pay, 30));
  if (clip(b.source, 50)) parts.push("きっかけ:" + clip(b.source, 50));
  if (clip(b.note, 300)) parts.push("ご希望:" + clip(b.note, 300));
  return parts.join(" / ");
}

function doPost(e) {
  try {
    var body = {};
    if (e && e.postData && e.postData.contents) {
      try {
        body = JSON.parse(e.postData.contents);
      } catch (_) {
        body = (e && e.parameter) || {};
      }
    } else {
      body = (e && e.parameter) || {};
    }
    var action = body.action || (e && e.parameter && e.parameter.action);

    if (action === "web_create") {
      var r = createBooking({
        source: SOURCE.WEB,
        therapistId: body.therapistId,
        therapistName: body.therapistName,
        dateStr: body.dateStr,
        timeLabel: body.timeLabel,
        course: body.course,
        price: body.price,
        customerName: body.customerName,
        tel: body.tel,
        email: body.email,
        idempotencyKey: body.idempotencyKey,
        staffMemo: webMemo_(body),
      });
      return json_(r);
    }

    if (action === "line_event") {
      // LINE署名はプロキシ側で検証済み。プロキシの共有シークレットを確認する。
      var secret = cfg_("PROXY_SHARED_SECRET", "");
      if (!secret || body.proxySecret !== secret) {
        return json_({ ok: false, reason: "unauthorized" });
      }
      var rr = createBooking({
        source: SOURCE.LINE,
        therapistId: body.therapistId,
        therapistName: body.therapistName,
        dateStr: body.dateStr,
        timeLabel: body.timeLabel,
        course: body.course,
        price: body.price,
        customerName: body.customerName,
        tel: body.tel,
        lineUserId: body.lineUserId,
        idempotencyKey: body.idempotencyKey,
        staffMemo: body.lineName ? "LINE表示名:" + String(body.lineName).slice(0, 50) : "",
        asConfirmed: true, // LINE予約はその場で確定（店舗方針）。署名検証済みルートのみ
      });
      return json_(rr);
    }

    if (action === "member_register") return json_(memberRegister_(body));
    // セラピスト本人のシフト入力（専用URLの鍵で本人を確認。お客様情報は返さない）
    if (action === "shift_me") return json_(therapistShiftMe_(body));
    if (action === "shift_set") return json_(therapistShiftSet_(body));
    // ご意見フォーム（/feedback/）：店舗へメール＋「ご意見」シートに記録
    if (action === "feedback") return json_(feedbackSubmit_(body));
    // お客様アンケート（/survey/）：回答を記録し、次回2,000円OFFのクーポン番号を発行
    if (action === "survey") return json_(surveySubmit_(body));

    return json_({ ok: false, reason: "unknown action" });
  } catch (err) {
    return json_({ ok: false, reason: String(err) });
  }
}

/* 公開の空き状況：個人情報を含めず、担当者別の占有区間のみ返す。
   取得に失敗したら ok:false を返す（＝フロントは「空き」と誤表示しない）。 */
function availabilityResponse_(p) {
  try {
    var want = p.date ? normDate_(p.date) : null;
    var rows = readLedger_();
    var busy = rows
      .filter(function (r) {
        if (ACTIVE_STATUSES.indexOf(r.status) < 0) return false;
        if (want && normDate_(fmtJst(r.startAt)) !== want) return false;
        return true;
      })
      .map(function (r) {
        // 個人情報は一切含めない（担当者ID・区間・状態のみ）
        return { th: r.therapistId, s: r.startAt, e: r.endAt, st: r.status };
      });
    if (!want) return jsonp_(p.callback, { ok: true, busy: busy });
    // 管理画面の○✖：手動の✖も「埋まっている時間」として返す（読めなければ全体を失敗にする＝空きと誤表示しない）
    var dateStr = keyToDate_(want);
    var pub = slotPublic_(dateStr, rows);
    return jsonp_(p.callback, { ok: true, busy: busy.concat(pub.busy), full: pub.full });
  } catch (err) {
    return jsonp_(p.callback, { ok: false, reason: "availability error" });
  }
}

function confirmPage_(token) {
  var r = confirmByToken(token);
  var msg = r.ok
    ? (r.already ? "ご予約はすでに確定済みです。ありがとうございます。" : "ご予約が確定しました。ご来店をお待ちしております。")
    : "確定できませんでした：" + (r.reason || "");
  var html =
    '<meta name="viewport" content="width=device-width,initial-scale=1">' +
    '<div style="font-family:sans-serif;max-width:420px;margin:40px auto;padding:0 20px;text-align:center;color:#333">' +
    '<h2 style="color:#5a4a33;letter-spacing:.08em">AROMA DIAMOND</h2>' +
    "<p style=\"font-size:15px;line-height:1.9\">" + msg + "</p></div>";
  return HtmlService.createHtmlOutput(html);
}

function serveAdmin_() {
  var email = currentStaffEmail_();
  if (!staffAllowed_(email)) {
    return HtmlService.createHtmlOutput(
      '<meta name="viewport" content="width=device-width,initial-scale=1">' +
        '<div style="font-family:sans-serif;max-width:420px;margin:40px auto;text-align:center;color:#333">' +
        "<h3>権限がありません</h3><p>ログイン中: " + (email || "不明") +
        "<br>管理者にGoogleアカウントの許可登録を依頼してください。</p></div>"
    );
  }
  var t = HtmlService.createTemplateFromFile("Admin");
  t.staffEmail = email;
  return t
    .evaluate()
    .setTitle("予約管理 | AROMA DIAMOND")
    .addMetaTag("viewport", "width=device-width, initial-scale=1")
    .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.DEFAULT);
}

/* roster を管理画面に渡す（担当者選択用。個人情報ではない）。
   IDは出勤シートの「担当者ID」列があればその安定ID、無ければ名前（従来互換）。 */
function adminTherapists() {
  requireStaff_();
  return { ok: true, therapists: therapistDirectory_().list };
}

/* ===================== セラピスト管理（出勤の登録・個別ページ） =====================
   出勤は既存の「出勤情報」シートに直接書き込む（サイト表示・WEB/LINE予約と同じデータ）。
   変更は「予約履歴」シートに SHIFT として記録する。 */
var WEEKDAY_JA_ = ["日", "月", "火", "水", "木", "金", "土"];
function keyToDate_(key) {
  key = +key;
  return Math.floor(key / 10000) + "/" + Math.floor((key % 10000) / 100) + "/" + (key % 100);
}
function addDays_(dstr, n) {
  var m = String(dstr).match(/(\d{4})\/(\d{1,2})\/(\d{1,2})/);
  if (!m) return "";
  var d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3] + n));
  return d.getUTCFullYear() + "/" + (d.getUTCMonth() + 1) + "/" + d.getUTCDate();
}
function dateLabel_(dstr) {
  var m = String(dstr).match(/(\d{4})\/(\d{1,2})\/(\d{1,2})/);
  if (!m) return String(dstr);
  var dow = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3])).getUTCDay();
  return +m[2] + "/" + +m[3] + "(" + WEEKDAY_JA_[dow] + ")";
}
function todayJst_() {
  return Utilities.formatDate(new Date(), "Asia/Tokyo", "yyyy/M/d");
}

/* 名簿（プロフィール）シート：「名前」と「年齢」の見出しを持つシートを自動で探す。
   Script Properties の THERAPIST_SHEET でシート名を指定することも可。見つからなければ null。 */
function profileSheet_() {
  var b = book_();
  // 既定はサイトが読んでいる「本日の出勤」。無い場合だけ、名前・年齢・タグ等の見出しで探す。
  var named = cfg_("THERAPIST_SHEET", "本日の出勤");
  var first = b.getSheetByName(named);
  var sheets = first ? [first] : b.getSheets();
  var skip = [SCHEDULE_SHEET, LEDGER_SHEET, HISTORY_SHEET, "応募", "予約", "LINE予約"];
  for (var k = 0; k < sheets.length; k++) {
    var sh = sheets[k];
    if (!sh || skip.indexOf(sh.getName()) >= 0 || sh.getLastRow() < 1) continue;
    var top = sh.getRange(1, 1, Math.min(5, sh.getLastRow()), Math.max(1, sh.getLastColumn())).getValues();
    for (var i = 0; i < top.length; i++) {
      var head = top[i].map(function (x) {
        return String(x).trim();
      });
      if (head.indexOf("名前") >= 0 && head.indexOf("年齢") >= 0 &&
          (first || head.indexOf("タグ") >= 0 || head.indexOf("スケジュール") >= 0 || head.indexOf("T") >= 0)) {
        return { sh: sh, hi: i, head: head, values: sh.getDataRange().getValues() };
      }
    }
  }
  return null;
}

/* セラピスト名の一覧。名簿シートの人を「表示順」（小さい順。空欄は後ろに名簿の順）で並べ、
   出勤シートにだけいる人を後ろに追加。サイトのセラピスト一覧・新人情報と同じ並びになる。 */
function therapistNames_() {
  var names = [];
  var add = function (n) {
    n = String(n || "").trim();
    if (n && names.indexOf(n) < 0) names.push(n);
  };
  try {
    var P = profileSheet_();
    if (P) {
      var ni = P.head.indexOf("名前"), ri = P.head.indexOf("表示順"), rows = [];
      for (var i = P.hi + 1; i < P.values.length; i++) {
        var r = ri >= 0 ? Number(String(P.values[i][ri]).replace(/[０-９]/g, function (c) { return String.fromCharCode(c.charCodeAt(0) - 0xfee0); }).trim()) : NaN;
        rows.push({ n: P.values[i][ni], r: String(P.values[i][ri] == null ? "" : P.values[i][ri]).trim() !== "" && isFinite(r) ? r : Infinity, i: i });
      }
      rows.sort(function (a, b) { return a.r - b.r || a.i - b.i; }).forEach(function (x) { add(x.n); });
    }
  } catch (e) {}
  therapistDirectory_().list.forEach(function (t) {
    add(t.name);
  });
  return names;
}

/* その日の営業（5:00〜翌5:00）に入っている有効予約のうち、[sMs,eMs) に収まらないもの。
   sMs が null なら全件（＝出勤が無くなった場合）。 */
function bookingsOutside_(rows, name, dstr, sMs, eMs) {
  var dayS = parseJstDateTime(dstr, "5:00"),
    dayE = parseJstDateTime(dstr, "翌5:00");
  var tid = resolveTherapistId_(name);
  return rows.filter(function (r) {
    if (ACTIVE_STATUSES.indexOf(r.status) < 0) return false;
    if (String(r.therapistName) !== name && String(r.therapistId) !== String(tid)) return false;
    if (!(r.startAt >= dayS && r.startAt < dayE)) return false;
    return sMs == null || !withinShift(r.startAt, r.endAt, sMs, eMs);
  });
}
function outsideWarning_(list, what) {
  if (!list.length) return "";
  return what + "予約が " + list.length + " 件あります（" +
    list.map(function (r) {
      return fmtJst(r.startAt).split(" ")[1] + " " + (r.customerName || "名前なし");
    }).join("、") + "）。予約の変更・キャンセルが必要か確認してください。";
}

/* 週間出勤表：from から days 日分（既定7日）の出勤と、セラピスト一覧を返す。 */
function adminShifts(fromStr, days) {
  requireStaff_();
  var from = normDate_(fromStr) ? keyToDate_(normDate_(fromStr)) : todayJst_();
  var n = Math.min(Math.max(parseInt(days, 10) || 7, 1), 31);
  var dates = [],
    keys = {};
  for (var i = 0; i < n; i++) {
    var d = addDays_(from, i);
    dates.push({ date: d, label: dateLabel_(d) });
    keys[normDate_(d)] = 1;
  }
  var S = schedSheet_(),
    c = S.c;
  var shifts = [];
  var names = therapistNames_();
  for (var r = S.hi + 1; r < S.values.length; r++) {
    var row = S.values[r];
    var info = shiftRowInfo_(S, row);
    if (!info.name || !keys[info.dateKey]) continue;
    if (names.indexOf(info.name) < 0) names.push(info.name);
    shifts.push({
      row: r + 1,
      date: keyToDate_(info.dateKey),
      name: info.name,
      time: info.time,
      status: c.status >= 0 ? String(row[c.status]).trim() : "",
      kbn: c.kbn >= 0 ? String(row[c.kbn]).trim() : "",
      absent: info.absent,
      draft: info.draft,
    });
  }
  return jsonSafe_({ ok: true, from: from, dates: dates, names: names, shifts: shifts });
}

/* 編集対象の行を特定（行番号と元の名前・日付が一致するか確認。ずれていたら null）。 */
function findShiftRow_(S, row, name, dateStr) {
  var r = +row;
  if (!r || r <= S.hi + 1 || r > S.values.length) return null;
  var info = shiftRowInfo_(S, S.values[r - 1]);
  if (info.name !== String(name || "").trim() || info.dateKey !== normDate_(dateStr)) return null;
  return r;
}

/* 名前か日付が入っている最後の行（1始まり）。見出し行しかなければ見出しの行。 */
function lastShiftRow_(S) {
  var last = S.hi + 1;
  for (var i = S.hi + 1; i < S.values.length; i++) {
    var r = S.values[i];
    if (String(r[S.c.name] == null ? "" : r[S.c.name]).trim() || (S.c.date >= 0 && String(r[S.c.date] == null ? "" : r[S.c.date]).trim())) last = i + 1;
  }
  return last;
}
/* 既存の「終了」に「翌」表記が使われているか（無ければ「2:00」のように翌を付けずに書く） */
function endUsesYoku_(S) {
  if (S.c.end < 0) return true;
  for (var i = S.hi + 1; i < S.values.length; i++) {
    if (/翌/.test(String(S.values[i][S.c.end] || ""))) return true;
  }
  return false;
}
/* 開始/終了の列がある表で、「出勤時間」列にも値が入っている運用か（空の運用なら触らない） */
function timeColHasValues_(S) {
  for (var i = S.hi + 1; i < S.values.length; i++) {
    if (String(S.values[i][S.c.time] == null ? "" : S.values[i][S.c.time]).trim()) return true;
  }
  return false;
}

/* 出勤の登録・変更。p = {row?, origName?, origDate?, name, date, start, end, status?, kbn?}
   row 無し＝新規（同じ人・同じ日の行があればそれを更新）。 */
function adminShiftSave(p) {
  return shiftUpsert_(p, requireStaff_());
}
/* 出勤の登録・変更の本体（管理画面とセラピスト用入力の共通）。actor は履歴に残す操作者。 */
function shiftUpsert_(p, actor) {
  var staff = actor;
  p = p || {};
  var name = String(p.name || "").trim();
  if (!name) return { ok: false, reason: "セラピストを選んでください。" };
  var dkey = normDate_(p.date);
  if (!dkey) return { ok: false, reason: "日付が不正です。" };
  var dstr = keyToDate_(dkey);
  var start = String(p.start || "").trim(),
    end = String(p.end || "").trim();
  var sMs = parseJstDateTime(dstr, start),
    eMs = parseJstDateTime(dstr, end);
  if (sMs == null || eMs == null) return { ok: false, reason: "出勤時間が不正です。" };
  if (eMs <= sMs) return { ok: false, reason: "終了は開始より後にしてください（深夜は「翌2:00」のように選んでください）。" };

  var res = withLock_(function () {
    var S = schedSheet_(),
      c = S.c;
    if (c.date < 0 || c.name < 0 || (c.time < 0 && !(c.start >= 0 && c.end >= 0)))
      return { ok: false, reason: "出勤情報シートに「日付」「名前」「出勤時間」（または「開始」「終了」）の列が必要です。" };
    // 追加の確認（セラピスト本人の入力で使う：登録済み・ほかの人との重なり）。ロック内で最新のシートを見て判定する
    if (typeof p.guard === "function") {
      var gerr = p.guard(S, sMs, eMs);
      if (gerr) return { ok: false, reason: gerr };
    }
    var target = -1,
      orig = null;
    if (p.row) {
      target = findShiftRow_(S, p.row, p.origName, p.origDate) || -1;
      if (target < 0) return { ok: false, reason: "出勤表がほかで更新されました。画面を更新してからやり直してください。" };
      orig = shiftRowInfo_(S, S.values[target - 1]);
    }
    for (var i = S.hi + 1; i < S.values.length; i++) {
      if (i + 1 === target) continue;
      var inf = shiftRowInfo_(S, S.values[i]);
      if (inf.name === name && inf.dateKey === dkey) {
        if (target < 0) target = i + 1; // 新規だが既に行がある → その行を更新
        else return { ok: false, reason: name + "さんの" + dateLabel_(dstr) + "の出勤はすでに登録されています。" };
      }
    }
    // 書き込みは「使う列のセルだけ」。行全体を書き戻すと、他の列の数式・チェックボックスを消してしまうため。
    var before = target > 0 ? S.values[target - 1].slice() : null;
    if (target < 0) target = lastShiftRow_(S) + 1; // 最後の出勤行のすぐ下（appendRow は書式や数式だけの行の下に行ってしまう）
    var cur = before || [];
    var put = {};
    // 日付・時刻は手入力と同じく文字のまま渡し、シートに日付/時刻として解釈させる（既存の行と同じ型に揃える。
    // 型が混ざるとサイトの取り込み（gviz）で値が空になり、その行がサイトに出ない）
    put[c.date] = dstr;
    if (c.label >= 0) put[c.label] = "'" + dateLabel_(dstr);
    put[c.name] = name;
    if (c.start >= 0 && c.end >= 0) {
      put[c.start] = start;
      // 既存の「終了」が「2:00」形式（翌なし）ならそれに合わせる（入力規則のリストに「翌」が無いため）
      put[c.end] = endUsesYoku_(S) ? end : end.replace(/^翌/, "");
      if (c.time >= 0 && timeColHasValues_(S)) put[c.time] = "'" + start + "〜" + end;
    } else if (c.end >= 0) {
      put[c.time] = start;
      put[c.end] = end;
    } else {
      put[c.time] = "'" + start + "〜" + end;
    }
    if (c.status >= 0) put[c.status] = String(p.status || "").trim() || String(cur[c.status] || "").trim() || "空きあり";
    if (c.present >= 0) put[c.present] = "○";
    if (c.kbn >= 0) put[c.kbn] = String(p.kbn || "").trim() || "確定";
    if (c.area >= 0 && !String(cur[c.area] || "").trim()) put[c.area] = "亀戸";
    Object.keys(put).forEach(function (j) {
      S.sh.getRange(target, +j + 1).setValue(put[j]);
    });
    var arr = put;
    logHistory_("SHIFT", staff, "出勤" + (before ? "変更" : "登録") + " " + name + " " + dstr, before, arr);
    return { ok: true, orig: orig };
  });
  if (!res.ok) return res;
  // 予約との整合チェック（警告のみ。予約は自動では動かさない）
  var rows = readLedger_();
  var warn = outsideWarning_(bookingsOutside_(rows, name, dstr, sMs, eMs), "この出勤時間の外に");
  if (res.orig && (res.orig.name !== name || res.orig.dateKey !== dkey)) {
    var w2 = outsideWarning_(bookingsOutside_(rows, res.orig.name, keyToDate_(res.orig.dateKey), null, null),
      "変更前（" + res.orig.name + " " + dateLabel_(res.orig.date) + "）に");
    warn = [warn, w2].filter(Boolean).join("\n");
  }
  var dep = autoDeployIfToday_(dstr);
  if (!dep.deployed && res.orig) dep = autoDeployIfToday_(keyToDate_(res.orig.dateKey));
  return { ok: true, warning: warn, deployed: dep.deployed };
}

/* 休みにする／出勤に戻す。p = {row, name, date, absent:true|false} */
function adminShiftSetAbsent(p) {
  var staff = requireStaff_();
  p = p || {};
  var res = withLock_(function () {
    var S = schedSheet_(),
      c = S.c;
    if (c.present < 0) return { ok: false, reason: "出勤情報シートに「出勤」列（○/✖️）がありません。" };
    var r = findShiftRow_(S, p.row, p.name, p.date);
    if (!r) return { ok: false, reason: "出勤表がほかで更新されました。画面を更新してからやり直してください。" };
    var cell = S.sh.getRange(r, c.present + 1);
    var before = cell.getValue();
    cell.setValue(p.absent ? "✖️" : "○");
    logHistory_("SHIFT", staff, (p.absent ? "休みに変更 " : "出勤に戻す ") + p.name + " " + p.date, { 出勤: before }, { 出勤: p.absent ? "✖️" : "○" });
    return { ok: true };
  });
  if (!res.ok) return res;
  var dstr = keyToDate_(normDate_(p.date));
  var dep = autoDeployIfToday_(dstr);
  if (!p.absent) return { ok: true, deployed: dep.deployed };
  return { ok: true, deployed: dep.deployed, warning: outsideWarning_(bookingsOutside_(readLedger_(), String(p.name).trim(), dstr, null, null), "この日に") };
}

/* 出勤の削除（登録間違いなど）。p = {row, name, date} */
function adminShiftDelete(p) {
  var staff = requireStaff_();
  p = p || {};
  var res = withLock_(function () {
    var S = schedSheet_();
    var r = findShiftRow_(S, p.row, p.name, p.date);
    if (!r) return { ok: false, reason: "出勤表がほかで更新されました。画面を更新してからやり直してください。" };
    var before = S.values[r - 1];
    S.sh.deleteRow(r);
    logHistory_("SHIFT", staff, "出勤削除 " + p.name + " " + p.date, before, null);
    return { ok: true };
  });
  if (!res.ok) return res;
  var dstr = keyToDate_(normDate_(p.date));
  var dep = autoDeployIfToday_(dstr);
  return { ok: true, deployed: dep.deployed, warning: outsideWarning_(bookingsOutside_(readLedger_(), String(p.name).trim(), dstr, null, null), "この日に") };
}

/* ==========================================================================
 * セラピスト本人のシフト入力（専用URL）
 *   ・管理画面でセラピストごとに専用URLを発行（URLの鍵はハッシュだけを非公開ファイルに保存）
 *   ・本人は今日から4週間先までの自分の出勤を「登録」だけできる（承認なしで即反映）。
 *     登録済みの日の変更・取消はお店（管理画面）が行う
 *   ・ほかのセラピストの出勤（休み以外）と1分でも重なる時間は登録できない（部屋が1室のため）。
 *     本人の画面には、各日のほかの人の出勤（名前と時間）を表示する
 *   ・お客様情報・予約状況は一切返さない
 *   ・書き込みは管理画面と同じ shiftUpsert_ を使う（出勤情報シートの書き方は共通）
 * ========================================================================== */
var SHIFT_LINK_SHEET = "シフト入力URL";
var SHIFT_LINK_HEADER = ["名前", "鍵(ハッシュ)", "発行日時(JST)", "発行者"];
var SHIFT_SELF_DAYS = 28;

function keyHash_(s) {
  var b = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, String(s), Utilities.Charset.UTF_8);
  return b.map(function (x) { return ((x + 256) % 256).toString(16).padStart(2, "0"); }).join("");
}
function shiftLinkUrl_(key) {
  return String(cfg_("SITE_URL", "https://aroma-daiamond.com/")).replace(/\/?$/, "/") + "shift/?k=" + encodeURIComponent(key);
}
/* 鍵 → セラピスト名（無効なら ""）。短時間に大量に試されないよう回数を制限。 */
function shiftNameByKey_(key) {
  key = String(key || "");
  if (!/^[0-9a-f]{40}$/.test(key)) return "";
  var h = keyHash_(key), name = "";
  sheetObjs_(privSheet_(SHIFT_LINK_SHEET, SHIFT_LINK_HEADER)).forEach(function (o) {
    if (String(o["鍵(ハッシュ)"]) === h) name = String(o["名前"] || "").trim();
  });
  return name;
}
function shiftRateOk_(key) {
  try {
    var c = CacheService.getScriptCache(), k = "shiftrate_" + keyHash_(key).slice(0, 16);
    var n = parseInt(c.get(k) || "0", 10) + 1;
    c.put(k, String(n), 600);
    return n <= 120;
  } catch (e) { return true; }
}
/* 管理画面：専用URLの発行（再発行すると前のURLは使えなくなる） */
function adminShiftLinkIssue(name) {
  var staff = requireStaff_();
  name = String(name || "").trim();
  if (!name) return { ok: false, reason: "セラピストが指定されていません。" };
  if (therapistNames_().indexOf(name) < 0) return { ok: false, reason: name + " さんは名簿にいません。" };
  var key = (Utilities.getUuid() + Utilities.getUuid()).replace(/-/g, "").slice(0, 40);
  withLock_(function () {
    var sh = privSheet_(SHIFT_LINK_SHEET, SHIFT_LINK_HEADER);
    var old = sheetObjs_(sh).filter(function (o) { return String(o["名前"]).trim() === name; }).map(function (o) { return o._row; });
    deleteRows_(sh, old);
    sh.appendRow([name, keyHash_(key), Utilities.formatDate(new Date(), "Asia/Tokyo", "yyyy/MM/dd HH:mm:ss"), staff]);
  });
  logHistory_("SHIFTLINK", staff, "シフト入力URLを発行 " + name, null, null);
  return { ok: true, url: shiftLinkUrl_(key) };
}
/* 管理画面：専用URLの無効化 */
function adminShiftLinkRevoke(name) {
  var staff = requireStaff_();
  name = String(name || "").trim();
  var n = 0;
  withLock_(function () {
    var sh = privSheet_(SHIFT_LINK_SHEET, SHIFT_LINK_HEADER);
    var rows = sheetObjs_(sh).filter(function (o) { return String(o["名前"]).trim() === name; }).map(function (o) { return o._row; });
    n = rows.length;
    deleteRows_(sh, rows);
  });
  if (n) logHistory_("SHIFTLINK", staff, "シフト入力URLを無効化 " + name, null, null);
  return { ok: true, revoked: n > 0 };
}
/* 管理画面：発行状況（URLそのものは保存していないので返せない） */
function adminShiftLinkStatus(name) {
  requireStaff_();
  name = String(name || "").trim();
  var at = "";
  sheetObjs_(privSheet_(SHIFT_LINK_SHEET, SHIFT_LINK_HEADER)).forEach(function (o) {
    if (String(o["名前"]).trim() === name) at = cellStr_(o["発行日時(JST)"]);
  });
  return { ok: true, issued: !!at, issuedAt: at };
}

/* 本人の出勤一覧（今日から4週間）。予約・お客様の情報は含めない。 */
function therapistShiftMe_(b) {
  if (!shiftRateOk_(b.key)) return { ok: false, reason: "しばらく時間をおいてからお試しください。" };
  var name = shiftNameByKey_(b.key);
  if (!name) return { ok: false, reason: "このURLは使えません。お店に新しいURLをお問い合わせください。" };
  var from = bizTodayStr_(), keys = {}, days = [];
  for (var i = 0; i < SHIFT_SELF_DAYS; i++) {
    var d = addDays_(from, i);
    keys[normDate_(d)] = days.length;
    days.push({ date: d, label: dateLabel_(d), start: "", end: "", absent: false });
  }
  days.forEach(function (d) { d.registered = false; d.others = []; });
  var S = schedSheet_();
  for (var r = S.hi + 1; r < S.values.length; r++) {
    var info = shiftRowInfo_(S, S.values[r]);
    if (!info.name || keys[info.dateKey] == null) continue;
    var day = days[keys[info.dateKey]];
    var base = parseJstDateTime(day.date, "0:00");
    var st = minLabel_((info.startMs - base) / 60000), en = minLabel_((info.endMs - base) / 60000);
    if (info.name === name) {
      day.registered = true;
      day.start = st;
      day.end = en;
      day.absent = !!info.absent;
    } else if (!info.absent && st && en) {
      day.others.push({ name: info.name, start: st, end: en }); // 休み以外は「埋まり」
    }
  }
  return jsonSafe_({ ok: true, name: name, days: days });
}
/* その日の0:00からの分 → "13:00" / "翌2:00"（読めないときは ""） */
function minLabel_(min) {
  if (!isFinite(min) || min < 0) return "";
  var h = Math.floor(min / 60), m = Math.round(min % 60);
  return (h >= 24 ? "翌" + (h - 24) : String(h)) + ":" + (m < 10 ? "0" : "") + m;
}
/* 受け付ける日付（今日〜4週間後）か */
function selfDateOk_(dateStr) {
  var k = normDate_(dateStr), t = normDate_(bizTodayStr_());
  if (!k || !t) return "";
  var last = normDate_(addDays_(bizTodayStr_(), SHIFT_SELF_DAYS - 1));
  return k >= t && k <= last ? keyToDate_(k) : "";
}
/* サイトへの反映（連続で押されても1分に1回まで） */
function selfDeploy_() {
  try {
    var c = CacheService.getScriptCache();
    if (c.get("shift_self_deploy")) return;
    c.put("shift_self_deploy", "1", 60);
  } catch (e) {}
  autoDeploy_();
}
/* 本人による登録・変更 */
function therapistShiftSet_(b) {
  if (!shiftRateOk_(b.key)) return { ok: false, reason: "しばらく時間をおいてからお試しください。" };
  var name = shiftNameByKey_(b.key);
  if (!name) return { ok: false, reason: "このURLは使えません。お店に新しいURLをお問い合わせください。" };
  var dstr = selfDateOk_(b.date);
  if (!dstr) return { ok: false, reason: "登録できるのは今日から4週間先までです。" };
  var start = String(b.start || "").trim(), end = String(b.end || "").trim();
  if (!/^(翌)?\d{1,2}:(00|30)$/.test(start) || !/^(翌)?\d{1,2}:(00|30)$/.test(end)) return { ok: false, reason: "時間は30分単位で選んでください。" };
  var sMs = parseJstDateTime(dstr, start), eMs = parseJstDateTime(dstr, end);
  if (sMs == null || eMs == null || eMs <= sMs) return { ok: false, reason: "終了は開始より後にしてください（深夜は「翌2:00」のように選んでください）。" };
  // 予約が出勤時間の外に出る変更は受け付けない（お客様の予約を守る）
  if (bookingsOutside_(readLedger_(), name, dstr, sMs, eMs).length)
    return { ok: false, reason: "この日はご予約が入っているため、この時間には変更できません。お店にご連絡ください。" };
  var dkey = normDate_(dstr);
  var guard = function (S, s0, e0) {
    for (var i = S.hi + 1; i < S.values.length; i++) {
      var inf = shiftRowInfo_(S, S.values[i]);
      if (!inf.name) continue;
      if (inf.name === name && inf.dateKey === dkey)
        return "この日はすでに登録されています。変更・取消はお店にご連絡ください。";
      if (inf.name !== name && !inf.absent && inf.startMs != null && inf.endMs != null && inf.startMs < e0 && s0 < inf.endMs) {
        var b0 = parseJstDateTime(inf.date, "0:00");
        return "この時間は " + inf.name + " さんの出勤（" + minLabel_((inf.startMs - b0) / 60000) + "〜" + minLabel_((inf.endMs - b0) / 60000) +
          "）と重なるため登録できません。空いている時間を選んでください。";
      }
    }
    return "";
  };
  var r = shiftUpsert_({ name: name, date: dstr, start: start, end: end, guard: guard }, "セラピスト本人（" + name + "）");
  if (!r.ok) return { ok: false, reason: r.reason };
  selfDeploy_();
  return { ok: true };
}
/* ==========================================================================
 * 本日の出勤（トップページの「本日の出勤」「只今の案内状況」）
 *   ・出る人は週間出勤表（出勤情報）の今日の行から自動（休み・申請中は出ない）
 *   ・管理画面で 空き状況（ステータス）・次の案内時刻（案内時刻）・並び順（並び）を変更
 *   ・保存するたびにサイトの作り直しを自動で開始（GITHUB_TOKEN がある場合）
 *   「今日」は営業日（朝6時までは前日）。案内時刻・並び の列が無ければ出勤情報シートの右端に追加する。
 * ========================================================================== */
var TODAY_STATUSES_ = ["空きあり", "残りわずか", "満員", "受付終了"];

function bizTodayStr_() {
  return bizDateOf(nowMs_());
}

function adminToday() {
  requireStaff_();
  var today = bizTodayStr_(), key = normDate_(today);
  var S = schedSheet_(), c = S.c;
  var list = [];
  for (var r = S.hi + 1; r < S.values.length; r++) {
    var row = S.values[r];
    var info = shiftRowInfo_(S, row);
    if (!info.name || info.dateKey !== key) continue;
    list.push({
      row: r + 1, name: info.name, time: info.time, absent: info.absent, draft: info.draft,
      status: c.status >= 0 ? String(row[c.status]).trim() : "",
      guideTime: c.guide >= 0 ? timeCell_(row[c.guide]) : "",
      order: c.order >= 0 && String(row[c.order]).trim() !== "" ? Number(row[c.order]) || 0 : null,
    });
  }
  // 並び（数字）→ 未設定はシートの順で後ろ
  list.forEach(function (x, i) { x._i = i; });
  list.sort(function (a, b) {
    var ao = a.order == null ? 1e9 : a.order, bo = b.order == null ? 1e9 : b.order;
    return ao - bo || a._i - b._i;
  });
  list.forEach(function (x) { delete x._i; });
  return jsonSafe_({ ok: true, date: today, label: dateLabel_(today), list: list, statuses: TODAY_STATUSES_, hasToken: !!ghToken_() });
}

/* 列が無ければ見出し行の右端に追加して、その列番号（0始まり）を返す。 */
function ensureSchedCol_(S, key, title) {
  if (S.c[key] >= 0) return S.c[key];
  var j = Math.max(S.head.length, S.sh.getLastColumn());
  S.sh.getRange(S.hi + 1, j + 1).setValue(title);
  S.head[j] = title;
  S.c[key] = j;
  return j;
}

/* p = {date, items:[{row, name, status, guideTime}]}（items の順番＝並び順） */
function adminTodaySave(p) {
  var staff = requireStaff_();
  p = p || {};
  var items = [].concat(p.items || []);
  if (!items.length) return { ok: false, reason: "保存する内容がありません。" };
  var today = bizTodayStr_();
  if (normDate_(p.date) !== normDate_(today)) return { ok: false, reason: "日付が変わりました。画面を更新してください。" };
  for (var i = 0; i < items.length; i++) {
    var st = String(items[i].status || "").trim();
    if (st.length > 12 || /[\n\r]/.test(st)) return { ok: false, reason: "空き状況が長すぎます：" + st };
    var gt = String(items[i].guideTime || "").trim();
    if (gt && parseJstDateTime(today, gt) == null) return { ok: false, reason: "案内時刻が不正です：" + gt };
  }
  var res = withLock_(function () {
    var S = schedSheet_();
    var rows = [];
    for (var k = 0; k < items.length; k++) {
      var r = findShiftRow_(S, items[k].row, items[k].name, today);
      if (!r) return { ok: false, reason: "出勤表がほかで更新されました。画面を更新してからやり直してください。" };
      rows.push(r);
    }
    var gcol = ensureSchedCol_(S, "guide", "案内時刻");
    var ocol = ensureSchedCol_(S, "order", "並び");
    var changes = [];
    items.forEach(function (it, idx) {
      var r = rows[idx];
      if (S.c.status >= 0) S.sh.getRange(r, S.c.status + 1).setValue(safeCell_(String(it.status || "").trim()));
      // 案内時刻は「翌1:00」なども文字のまま
      S.sh.getRange(r, gcol + 1).setValue(it.guideTime ? "'" + String(it.guideTime).trim() : "");
      S.sh.getRange(r, ocol + 1).setValue(idx + 1);
      changes.push(it.name + ":" + (it.status || "") + (it.guideTime ? " " + it.guideTime + "〜" : ""));
    });
    logHistory_("TODAY", staff, "本日の出勤を更新 " + today, null, { items: changes });
    return { ok: true };
  });
  if (!res.ok) return res;
  var d = autoDeploy_();
  return { ok: true, deployed: d.deployed, note: d.note };
}

/* 保存後にサイトの作り直しを開始（鍵が無い・失敗しても保存自体は成功扱い）。 */
function autoDeploy_() {
  if (!ghToken_()) return { deployed: false, note: "シートに保存しました。サイトへは数時間おきの自動更新で反映されます（すぐ反映するにはGitHubの鍵の設定が必要です）。" };
  try {
    ghDispatchDeploy_();
    return { deployed: true, note: "" };
  } catch (e) {
    return { deployed: false, note: "シートには保存しましたが、サイトへの反映の開始に失敗しました（" + e.message + "）。" };
  }
}
/* 今日（営業日）以降の出勤を変えたら自動反映。
   GitHub の「15分ごと」の定期実行は実際には数時間おきになることがあり、
   今日だけ反映していると、出勤情報ページ・WEB予約の日付が古いまま残るため。過去の日の修正は反映しない。 */
function autoDeployIfToday_(dateStr) {
  var k = normDate_(dateStr), today = normDate_(bizTodayStr_()); // YYYYMMDD の数値（読めなければ ""）
  if (k === "" || today === "" || k < today) return { deployed: false, note: "" };
  return autoDeploy_();
}

/* 毎朝（営業日が切り替わる6時台）にサイトを作り直す。
   setupDailySiteRebuild() をエディタで1回実行すると、毎日 6時台に dailySiteRebuild が動く。 */
function dailySiteRebuild() {
  if (ghToken_()) ghDispatchDeploy_();
}
function setupDailySiteRebuild() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === "dailySiteRebuild") ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger("dailySiteRebuild").timeBased().everyDays(1).atHour(6).nearMinute(5).inTimezone("Asia/Tokyo").create();
  return "毎朝6時台にサイトを作り直す設定をしました。";
}

/* セラピスト個別ページ：プロフィール（名簿シートの値）・今後2週間の出勤・今後の予約・件数。 */
function adminTherapistDetail(name) {
  requireStaff_();
  name = String(name || "").trim();
  if (!name) return { ok: false, reason: "セラピストが指定されていません。" };
  var profile = [];
  try {
    var P = profileSheet_();
    if (P) {
      var ni = P.head.indexOf("名前");
      for (var i = P.hi + 1; i < P.values.length; i++) {
        if (String(P.values[i][ni]).trim() !== name) continue;
        P.head.forEach(function (h, j) {
          var v = P.values[i][j];
          if (h && h !== "名前" && String(v).trim() !== "") profile.push({ label: h, value: cellStr_(v) });
        });
        break;
      }
    }
  } catch (e) {}

  var today = todayJst_();
  var keys = {};
  for (var d = 0; d < 14; d++) keys[normDate_(addDays_(today, d))] = 1;
  var shifts = [];
  var S = schedSheet_();
  for (var r = S.hi + 1; r < S.values.length; r++) {
    var info = shiftRowInfo_(S, S.values[r]);
    if (info.name !== name || !keys[info.dateKey]) continue;
    shifts.push({
      row: r + 1, date: keyToDate_(info.dateKey), label: dateLabel_(info.date), time: info.time,
      absent: info.absent, draft: info.draft,
      status: S.c.status >= 0 ? String(S.values[r][S.c.status]).trim() : "",
    });
  }
  shifts.sort(function (a, b) {
    return normDate_(a.date) - normDate_(b.date);
  });

  var tid = resolveTherapistId_(name);
  var mine = readLedger_().filter(function (x) {
    return String(x.therapistName) === name || String(x.therapistId) === String(tid);
  });
  var dayStart = parseJstDateTime(today, "0:00");
  var upcoming = mine
    .filter(function (x) {
      return ACTIVE_STATUSES.indexOf(x.status) >= 0 && x.endAt >= dayStart;
    })
    .sort(function (a, b) {
      return a.startAt - b.startAt;
    })
    .map(function (x) {
      return {
        id: x.id, start: fmtJst(x.startAt), end: fmtJst(x.endAt), course: x.course, price: x.price,
        customerName: x.customerName, status: x.status, statusLabel: STATUS_LABEL[x.status], source: x.source,
      };
    });
  var ym = today.split("/").slice(0, 2).join("/");
  var monthCount = mine.filter(function (x) {
    return x.status === STATUS.CONFIRMED && fmtJst(x.startAt).indexOf(ym.replace(/\/(\d)$/, "/0$1")) === 0;
  }).length;
  return jsonSafe_({
    ok: true, name: name, profile: profile, shifts: shifts, bookings: upcoming,
    counts: { thisMonth: monthCount, upcoming: upcoming.length },
  });
}

/* ===================== プロフィール編集・写真・サイトへの反映 =====================
   ・プロフィールの正本は「本日の出勤」シート（サイトはこのシートを読み込む）。
   ・写真ファイルはサイトのリポジトリ(public/)に置く必要があるため、GitHub API で登録する。
   ・旧来の上書きファイル（data/therapist-details.json・data/photo-overrides.json）の値は
     編集画面に表示し、保存時にシートへ移して上書きファイルから外す（以後はシートが正本）。
   Script Properties:
     GITHUB_TOKEN  … このリポジトリだけに「Contents」「Actions」の読み書き権限を持つトークン
     GITHUB_REPO   … 既定 "naoxxx0320-del/-"   GITHUB_BRANCH … 既定 "main"
     SITE_URL      … 既定 "https://aroma-daiamond.com/"（写真のプレビュー用） */
var PROFILE_FIELDS_ = [
  { key: "表示名", label: "表示名（フルネーム）", hint: "例：白花 かれん（空なら名前を表示）", group: "基本" },
  { key: "年齢", group: "基本" },
  { key: "T", label: "身長（T）", group: "基本" },
  { key: "B", label: "バスト（B）", group: "基本" },
  { key: "カップ", group: "基本" },
  { key: "W", label: "ウエスト（W）", group: "基本" },
  { key: "H", label: "ヒップ（H）", group: "基本" },
  { key: "新人", type: "check", label: "新人（NEWマーク）", group: "基本" },
  { key: "在籍", hint: "「退店」「休業」と入れるとサイトに表示されません（空欄＝在籍）", group: "基本" },
  { key: "タグ", hint: "「;」区切り　例：癒し系;スレンダー;笑顔が素敵", group: "紹介" },
  { key: "プロフィール", type: "textarea", label: "紹介文", group: "紹介" },
  { key: "SNS", hint: "「;」区切り", group: "紹介" },
  // 個別ページの「プロフィール」（質問と回答）。空欄の項目はサイトに表示しない。
  // ※サイト側（scripts/fetch-sheets.mjs の PROFILE_QA_KEYS）と同じ順・同じ名前にすること。
  { key: "出身地", hint: "個人が特定されない範囲で（例：関東）。空欄なら表示しません", group: "プロフィール（質問と回答）" },
  { key: "血液型", hint: "例：A", group: "プロフィール（質問と回答）" },
  { key: "性格", hint: "例：おっとり、マイペース", group: "プロフィール（質問と回答）" },
  { key: "チャームポイント", hint: "例：笑顔", group: "プロフィール（質問と回答）" },
  { key: "現職", hint: "個人が特定されない範囲で（例：学生）。空欄なら表示しません", group: "プロフィール（質問と回答）" },
  { key: "趣味", hint: "例：旅行", group: "プロフィール（質問と回答）" },
  { key: "得意な技", hint: "例：ヘッドマッサージ", group: "プロフィール（質問と回答）" },
  { key: "接客スタイル", hint: "本人に確認した内容だけ（例：会話多めでリラックス）。空欄なら表示しません", group: "プロフィール（質問と回答）" },
  { key: "対応コース", hint: "料金ページのコース名で（例：90分・120分）。空欄なら表示しません", group: "プロフィール（質問と回答）" },
  { key: "好きな食べ物・飲み物", group: "プロフィール（質問と回答）" },
  { key: "メッセージ", type: "textarea", hint: "お客様へのひとこと", group: "プロフィール（質問と回答）" },
  { key: "ハート", hint: "pink / diamond", group: "紹介" },
  { key: "ラベル", hint: "ハートの中の文字", group: "紹介" },
  { key: "出勤", hint: "✖️ で本日はお休み（サイトの「本日出勤」に出ません）。空欄・○＝本日出勤", group: "本日の出勤カード" },
  { key: "案内時刻", group: "本日の出勤カード" },
  { key: "出勤リボン", group: "本日の出勤カード" },
  { key: "スケジュール", hint: "例：本日 13:00〜翌2:00", group: "本日の出勤カード" },
  { key: "サブ", hint: "例：ご予約受付中", group: "本日の出勤カード" },
  { key: "ステータス", hint: "例：空きあり", group: "本日の出勤カード" },
];
var DETAILS_PATH_ = "data/therapist-details.json";
var PHOTO_OV_PATH_ = "data/photo-overrides.json";

/* 上書きファイル（therapist-details.json の1人分）→ シートの列の値。consumed は移せた項目。 */
function detailsToSheet_(ov) {
  var v = {},
    used = {};
  ov = ov || {};
  (ov.stats || []).forEach(function (x) {
    var m = String(x).match(/^([TBWH])\.([^()]*)(?:\((.+)\))?$/);
    if (!m) return;
    if (m[2]) v[m[1]] = m[2];
    if (m[1] === "B" && m[3]) v["カップ"] = m[3];
  });
  if (ov.stats) used.stats = 1;
  var map = {
    nameFull: "表示名", age: "年齢", height: "T", cup: "カップ", profile: "プロフィール",
    heart: "ハート", heartLabel: "ラベル", ribbon: "出勤リボン", sched: "スケジュール",
    schedSub: "サブ", status: "ステータス", guideTime: "案内時刻",
  };
  Object.keys(map).forEach(function (k) {
    if (ov[k] == null) return;
    v[map[k]] = String(ov[k]);
    used[k] = 1;
  });
  if (ov.tags) { v["タグ"] = [].concat(ov.tags).join(";"); used.tags = 1; }
  if (ov.sns) { v["SNS"] = [].concat(ov.sns).join(";"); used.sns = 1; }
  if (ov.isNew != null) { v["新人"] = ov.isNew ? "○" : ""; used.isNew = 1; }
  return { values: v, consumed: used };
}

/* ---- GitHub ---- */
function ghToken_() { return cfg_("GITHUB_TOKEN", ""); }
function ghRepo_() { return cfg_("GITHUB_REPO", "naoxxx0320-del/-"); }
function ghBranch_() { return cfg_("GITHUB_BRANCH", "main"); }
function ghRaw_(method, path, body) {
  var tok = ghToken_();
  if (!tok) throw new Error("GitHubの鍵（GITHUB_TOKEN）が設定されていません。");
  var opt = {
    method: method,
    headers: { Authorization: "Bearer " + tok, Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28" },
    muteHttpExceptions: true,
  };
  if (body) {
    opt.contentType = "application/json";
    opt.payload = JSON.stringify(body);
  }
  var res = UrlFetchApp.fetch("https://api.github.com/repos/" + ghRepo_() + path, opt);
  var txt = res.getContentText();
  var json = null;
  try { json = txt ? JSON.parse(txt) : {}; } catch (e) { json = {}; }
  return { code: res.getResponseCode(), json: json };
}
function gh_(method, path, body) {
  var r = ghRaw_(method, path, body);
  if (r.code >= 300) {
    var why = r.code === 401 ? "GitHubの鍵が無効か、期限切れです"
      : r.code === 403 || r.code === 404 ? "GitHubの鍵に必要な権限がありません（このリポジトリの Contents と Actions の読み書き）"
      : "GitHubでエラーが発生しました";
    throw new Error(why + "（" + r.code + "）");
  }
  return r.json;
}
function encPath_(path) {
  return String(path).split("/").map(encodeURIComponent).join("/");
}
/* 複数の GET をまとめて並列に送る（待ち時間を短くする）。戻り値は ghRaw_ と同じ形の配列。 */
function ghGetAll_(paths) {
  var tok = ghToken_();
  if (!tok) throw new Error("GitHubの鍵（GITHUB_TOKEN）が設定されていません。");
  var reqs = paths.map(function (p) {
    return {
      url: "https://api.github.com/repos/" + ghRepo_() + p,
      method: "get",
      headers: { Authorization: "Bearer " + tok, Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28" },
      muteHttpExceptions: true,
    };
  });
  var res = typeof UrlFetchApp.fetchAll === "function" ? UrlFetchApp.fetchAll(reqs) : reqs.map(function (r) { return UrlFetchApp.fetch(r.url, r); });
  return res.map(function (x) {
    var txt = x.getContentText(), json = null;
    try { json = txt ? JSON.parse(txt) : {}; } catch (e) { json = {}; }
    return { code: x.getResponseCode(), json: json };
  });
}
/* contents API の結果 → JSON（無い・読めないときは {}） */
function repoJsonOf_(r) {
  if (!r || r.code !== 200 || !r.json || !r.json.content) return {};
  try {
    var txt = Utilities.newBlob(Utilities.base64Decode(String(r.json.content).replace(/\s/g, ""))).getDataAsString("UTF-8");
    return JSON.parse(txt || "{}") || {};
  } catch (e) { return {}; }
}
function contentsPath_(path) {
  return "/contents/" + encPath_(path) + "?ref=" + encodeURIComponent(ghBranch_());
}

/* リポジトリ内のJSONを読む。鍵があればAPI（最新）、無ければ公開URL。無ければ {}。 */
function readRepoJson_(path) {
  var txt = "";
  if (ghToken_()) {
    var r = ghRaw_("GET", "/contents/" + encPath_(path) + "?ref=" + encodeURIComponent(ghBranch_()));
    if (r.code === 404) return {};
    if (r.code >= 300) gh_("GET", "/contents/" + encPath_(path)); // エラー内容を投げる
    txt = Utilities.newBlob(Utilities.base64Decode(String(r.json.content || "").replace(/\s/g, ""))).getDataAsString("UTF-8");
  } else {
    var res = UrlFetchApp.fetch("https://raw.githubusercontent.com/" + ghRepo_() + "/" + ghBranch_() + "/" + encPath_(path), { muteHttpExceptions: true });
    if (res.getResponseCode() !== 200) return {};
    txt = res.getContentText();
  }
  try { return JSON.parse(txt || "{}") || {}; } catch (e) { return {}; }
}
/* 1回のコミットで複数ファイルを登録（main へ push → サイトが自動で作り直される）。
   files は配列、または最新の内容を読み直して配列を返す関数（同時更新でやり直す場合に備える）。
   要素: {path, content, encoding:"utf-8"|"base64"} または削除 {path, remove:true}。空配列なら何もしない。 */
function ghCommit_(message, files) {
  var br = ghBranch_();
  for (var attempt = 0; attempt < 3; attempt++) {
    var list = typeof files === "function" ? files() : files;
    if (!list || !list.length) return null;
    var baseSha = gh_("GET", "/git/ref/heads/" + encodeURIComponent(br)).object.sha;
    var baseTree = gh_("GET", "/git/commits/" + baseSha).tree.sha;
    var tree = list.map(function (f) {
      // f.remove が true のファイルは削除（sha: null）。存在するファイルだけを渡すこと。
      if (f.remove) return { path: f.path, mode: "100644", type: "blob", sha: null };
      var b = gh_("POST", "/git/blobs", { content: f.content, encoding: f.encoding || "utf-8" });
      return { path: f.path, mode: "100644", type: "blob", sha: b.sha };
    });
    var t = gh_("POST", "/git/trees", { base_tree: baseTree, tree: tree });
    var c = gh_("POST", "/git/commits", { message: message, tree: t.sha, parents: [baseSha] });
    var r = ghRaw_("PATCH", "/git/refs/heads/" + encodeURIComponent(br), { sha: c.sha, force: false });
    if (r.code < 300) return c.sha;
    if (r.code !== 422) gh_("PATCH", "/git/refs/heads/" + encodeURIComponent(br), { sha: c.sha, force: false });
  }
  throw new Error("ほかの更新と重なりました。少し待ってからもう一度保存してください。");
}
function ghDispatchDeploy_() {
  gh_("POST", "/actions/workflows/deploy.yml/dispatches", { ref: ghBranch_() });
}
/* シートに書く値：= + @ で始まる文字は数式として解釈されないよう ' を付ける。 */
function safeCell_(v) {
  var s = String(v == null ? "" : v);
  return /^[=+@]/.test(s) ? "'" + s : s;
}

/* 編集画面用：シートの値＋旧上書きファイルの値（あれば優先）＋写真の一覧。 */
function adminProfileGet(name) {
  requireStaff_();
  name = String(name || "").trim();
  var P = profileSheet_();
  if (!P) return { ok: false, reason: "「本日の出勤」シートが見つかりません。" };
  var ni = P.head.indexOf("名前");
  var row = null;
  if (name) {
    for (var i = P.hi + 1; i < P.values.length; i++) {
      if (String(P.values[i][ni]).trim() === name) { row = P.values[i]; break; }
    }
  }
  var values = {};
  P.head.forEach(function (h, j) {
    if (h) values[h] = row ? cellStr_(row[j]) : "";
  });
  var det = {}, pho = null, ovErr = "";
  if (row) {
    try {
      det = readRepoJson_(DETAILS_PATH_)[name] || {};
      pho = readRepoJson_(PHOTO_OV_PATH_)[name];
    } catch (e) {
      ovErr = "旧設定ファイルを読めませんでした（" + e.message + "）。";
    }
  }
  // 新しく追加する人は「本日の出勤」に出ないよう、出勤を ✖️ で始める（サイトは ✖️ 以外を本日出勤と表示）
  if (!row) values["出勤"] = "✖️";
  var mapped = detailsToSheet_(det).values;
  Object.keys(mapped).forEach(function (k) { values[k] = mapped[k]; });
  if (/^(1|true|○|◯|〇|はい|yes|y)$/i.test(String(values["新人"] || "").trim())) values["新人"] = "○";
  var photos = pho != null ? [].concat(pho) : String(values["写真"] || "").split(";");
  photos = photos.map(function (x) { return String(x).trim(); }).filter(Boolean);
  var known = PROFILE_FIELDS_.map(function (f) { return f.key; });
  var fields = PROFILE_FIELDS_.slice();
  P.head.forEach(function (h) {
    // 表示順は出勤表の ▲▼ で変えるため、編集画面には出さない
    if (h && h !== "名前" && h !== "写真" && h !== "表示順" && known.indexOf(h) < 0) fields.push({ key: h, group: "その他" });
  });
  return jsonSafe_({
    ok: true, name: name, exists: !!row, fields: fields, values: values, photos: photos,
    siteUrl: cfg_("SITE_URL", "https://aroma-daiamond.com/"), hasToken: !!ghToken_(),
    migrated: Object.keys(det).length > 0 || pho != null, warning: ovErr,
  });
}

/* 保存：シートに書き込み、旧上書きファイルにあればそこから外し、サイトの作り直しを開始。
   p = {name, isNew, values:{列名:値}, photos:[ファイル名…]} */
function adminProfileSave(p) {
  var staff = requireStaff_();
  p = p || {};
  var name = String(p.name || "").trim();
  if (!name) return { ok: false, reason: "名前を入力してください。" };
  if (/[;\n\r\t]/.test(name) || name.length > 30) return { ok: false, reason: "名前に使えない文字が含まれています。" };
  var vals = p.values || {};
  var photos = p.photos ? [].concat(p.photos).map(function (x) { return String(x).trim(); }).filter(Boolean) : null;
  if (photos && photos.some(function (f) { return !/^[\w.\-]+\.(jpe?g|png|webp)$/i.test(f) && !/^https?:\/\//.test(f); }))
    return { ok: false, reason: "写真のファイル名が不正です。" };

  var needGit = false;
  if (!p.isNew) {
    var det = readRepoJson_(DETAILS_PATH_)[name], pho = readRepoJson_(PHOTO_OV_PATH_)[name];
    needGit = (det && Object.keys(detailsToSheet_(det).consumed).length > 0) || pho != null;
    if (needGit && !ghToken_())
      return { ok: false, reason: "この方の情報は旧設定ファイルにも入っているため、保存にはGitHubの鍵（GITHUB_TOKEN）の設定が必要です。" };
  }
  if (p.isNew && !String(vals["出勤"] || "").trim()) vals["出勤"] = "✖️";
  var allow = PROFILE_FIELDS_.map(function (f) { return f.key; }).concat(["写真"]);
  var res = withLock_(function () {
    var P = profileSheet_();
    if (!P) return { ok: false, reason: "「本日の出勤」シートが見つかりません。" };
    var head = P.head.slice(),
      ni = head.indexOf("名前");
    var rowNum = -1;
    for (var i = P.hi + 1; i < P.values.length; i++) {
      if (String(P.values[i][ni]).trim() === name) { rowNum = i + 1; break; }
    }
    if (rowNum < 0 && !p.isNew) return { ok: false, reason: "名簿に見つかりません。画面を更新してください。" };
    if (rowNum > 0 && p.isNew) return { ok: false, reason: "同じ名前のセラピストがすでにいます。" };
    // 値がある項目で、シートに列が無いもの（表示名・紹介文・写真など）は列を追加
    var addCols = Object.keys(vals).filter(function (k) {
      return allow.indexOf(k) >= 0 && head.indexOf(k) < 0 && String(vals[k] || "").trim() !== "";
    });
    if (photos && photos.length && head.indexOf("写真") < 0) addCols.push("写真");
    addCols.forEach(function (k) {
      head.push(k);
      P.sh.getRange(P.hi + 1, head.length).setValue(k);
    });
    var width = Math.max(head.length, P.sh.getLastColumn());
    var arr;
    if (rowNum > 0) arr = P.sh.getRange(rowNum, 1, 1, width).getValues()[0];
    else { arr = []; for (var w = 0; w < width; w++) arr.push(""); }
    arr[ni] = name;
    Object.keys(vals).forEach(function (k) {
      var j = head.indexOf(k);
      if (j < 0 || k === "名前" || k === "写真") return;
      arr[j] = safeCell_(vals[k]);
    });
    if (photos) arr[head.indexOf("写真")] = photos.join(";");
    if (rowNum > 0) P.sh.getRange(rowNum, 1, 1, width).setValues([arr]);
    else P.sh.appendRow(arr);
    logHistory_("PROFILE", staff, (rowNum > 0 ? "プロフィール更新 " : "セラピスト追加 ") + name, null, null);
    return { ok: true };
  });
  if (!res.ok) return res;

  var deployed = false, note = "";
  try {
    if (needGit) {
      var sha = ghCommit_("管理画面: " + name + " のプロフィールをシートへ移行", function () {
        var d = readRepoJson_(DETAILS_PATH_), q = readRepoJson_(PHOTO_OV_PATH_), files = [];
        if (d[name]) {
          var used = detailsToSheet_(d[name]).consumed, rest = {};
          Object.keys(d[name]).forEach(function (k) { if (!used[k]) rest[k] = d[name][k]; });
          if (Object.keys(rest).length) d[name] = rest; else delete d[name];
          files.push({ path: DETAILS_PATH_, content: JSON.stringify(d, null, 2) + "\n" });
        }
        if (q[name] != null) {
          delete q[name];
          files.push({ path: PHOTO_OV_PATH_, content: JSON.stringify(q, null, 2) + "\n" });
        }
        return files;
      });
      deployed = !!sha; // push でサイトの作り直しが始まる
    }
    if (!deployed && ghToken_()) { ghDispatchDeploy_(); deployed = true; }
  } catch (e) {
    note = "シートには保存しましたが、サイトへの反映の開始に失敗しました（" + e.message + "）。";
  }
  if (!ghToken_()) note = "シートに保存しました。サイトには次の自動更新（数時間おき）で反映されます。すぐ反映するにはGitHubの鍵の設定が必要です。";
  return { ok: true, deployed: deployed, note: note };
}

/* 表示順の保存（管理画面の出勤表の ▲▼ で並べ替えて「並び順を保存」）。
   names = 上から順の名前の配列。名簿シートの「表示順」列に 1,2,3… を書き込む（列が無ければ作る）。
   一覧に無い名簿の人は、並べた人の後ろに名簿の順で番号を付ける。保存後にサイトを作り直す。 */
function adminTherapistOrderSave(names) {
  var staff = requireStaff_();
  var list = [].concat(names || []).map(function (x) { return String(x || "").trim(); }).filter(Boolean);
  if (!list.length || list.length > 300) return { ok: false, reason: "並び順が読み取れませんでした。画面を更新してください。" };
  var res = withLock_(function () {
    var P = profileSheet_();
    if (!P) return { ok: false, reason: "「本日の出勤」シートが見つかりません。" };
    var head = P.head.slice(), ni = head.indexOf("名前"), ri = head.indexOf("表示順");
    if (ni < 0) return { ok: false, reason: "名簿シートに「名前」列がありません。" };
    if (ri < 0) {
      ri = Math.max(head.length, P.sh.getLastColumn());
      P.sh.getRange(P.hi + 1, ri + 1).setValue("表示順");
    }
    var rows = [];
    for (var i = P.hi + 1; i < P.values.length; i++) rows.push(String(P.values[i][ni]).trim());
    var ordered = list.filter(function (n) { return rows.indexOf(n) >= 0; });
    rows.forEach(function (n) { if (n && ordered.indexOf(n) < 0) ordered.push(n); });
    var out = rows.map(function (n) { var k = ordered.indexOf(n); return [n && k >= 0 ? k + 1 : ""]; });
    if (out.length) P.sh.getRange(P.hi + 2, ri + 1, out.length, 1).setValues(out);
    logHistory_("PROFILE", staff, "表示順を変更", null, { order: ordered.slice(0, 50) });
    return { ok: true };
  });
  if (!res.ok) return res;
  var d = autoDeploy_();
  return { ok: true, deployed: d.deployed, note: d.note };
}

/* 写真の登録：ブラウザで縮小した画像（dataURL）をサイトのリポジトリ public/ に追加。
   返したファイル名を編集画面の写真一覧に加え、「保存」でシートの写真列に書き込む。 */
function adminPhotoUpload(p) {
  requireStaff_();
  p = p || {};
  if (!ghToken_()) return { ok: false, reason: "写真の登録には、GitHubの鍵（GITHUB_TOKEN）の設定が必要です。" };
  var m = String(p.dataUrl || "").match(/^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+\/=]+)$/);
  if (!m) return { ok: false, reason: "画像の形式が読み取れませんでした（JPEG・PNG・WebPに対応）。" };
  if (m[2].length > 4 * 1024 * 1024) return { ok: false, reason: "画像が大きすぎます。" };
  var file = "therapist-" + Utilities.formatDate(new Date(), "Asia/Tokyo", "yyyyMMddHHmmss") + "-" +
    Math.random().toString(36).slice(2, 6) + "." + (m[1] === "jpeg" ? "jpg" : m[1]);
  ghCommit_("管理画面: 写真を追加（" + String(p.name || "").slice(0, 20) + "）", [
    { path: "public/" + file, content: m[2], encoding: "base64" },
  ]);
  return { ok: true, file: file };
}

/* ===================== お知らせ・ブログ（サイトの /news/） =====================
   記事は GitHub の data/news.json に保存する（保存すると main へ push され、サイトが自動で作り直される）。
   写真は public/news-*.jpg として登録する。下書き（status:"draft"）はサイトに出さない。
   お客様情報は扱わない（店舗からのお知らせだけ）。 */
var NEWS_PATH_ = "data/news.json";
function newsRead_() {
  var d = readRepoJson_(NEWS_PATH_);
  var posts = d && Array.isArray(d.posts) ? d.posts : [];
  return { meta: d || {}, posts: posts };
}
function newsSort_(posts) {
  return posts.slice().sort(function (a, b) {
    return String(b.date).localeCompare(String(a.date)) || String(b.id).localeCompare(String(a.id));
  });
}
function newsClean_(v, max) {
  return String(v == null ? "" : v).replace(/\r\n?/g, "\n").replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, "").trim().slice(0, max);
}
function adminNewsList() {
  requireStaff_();
  if (!ghToken_()) return { ok: false, reason: "お知らせの投稿には、GitHubの鍵（GITHUB_TOKEN）の設定が必要です。" };
  return jsonSafe_({ ok: true, posts: newsSort_(newsRead_().posts) });
}
/* 保存（新規・修正）。p = {id?, date:"YYYY-MM-DD", title, body, image:"news-….jpg"|"", status:"public"|"draft"} */
function adminNewsSave(p) {
  var staff = requireStaff_();
  if (!ghToken_()) return { ok: false, reason: "お知らせの投稿には、GitHubの鍵（GITHUB_TOKEN）の設定が必要です。" };
  p = p || {};
  var title = newsClean_(p.title, 60), body = newsClean_(p.body, 5000), date = newsClean_(p.date, 10);
  var image = newsClean_(p.image, 80), status = p.status === "draft" ? "draft" : "public";
  if (!title) return { ok: false, reason: "タイトルを入力してください。" };
  if (!body) return { ok: false, reason: "本文を入力してください。" };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return { ok: false, reason: "日付を選んでください。" };
  // サイトの public/ にある画像のファイル名だけ（フォルダ指定や記号は不可）
  if (image && !/^[\w\-]+\.(jpe?g|png|webp)$/i.test(image)) return { ok: false, reason: "写真のファイル名が不正です。" };
  var now = Utilities.formatDate(new Date(nowMs_()), "Asia/Tokyo", "yyyy-MM-dd'T'HH:mm:ssXXX");
  var d = newsRead_(), posts = d.posts.slice(), id = String(p.id || "").trim();
  var post;
  if (id) {
    post = posts.filter(function (x) { return x.id === id; })[0];
    if (!post) return { ok: false, reason: "記事が見つかりません。画面を更新してください。" };
  } else {
    // URL に使う id：日付＋短い乱数（日本語のタイトルはURLに入れない）
    id = date.replace(/-/g, "") + "-" + Math.random().toString(36).slice(2, 6);
    post = { id: id, createdAt: now };
    posts.push(post);
  }
  post.date = date; post.title = title; post.body = body; post.image = image; post.status = status; post.updatedAt = now;
  var out = { _comment: "お知らせ・ブログ（管理画面の「お知らせ」から編集）。status:draft はサイトに出さない。", posts: newsSort_(posts) };
  ghCommit_("管理画面: お知らせを保存（" + title.slice(0, 20) + "）", [
    { path: NEWS_PATH_, content: JSON.stringify(out, null, 2) + "\n" },
  ]);
  logHistory_("NEWS", staff, "お知らせを保存 " + title.slice(0, 30), null, { id: id, status: status });
  return { ok: true, id: id };
}
function adminNewsDelete(id) {
  var staff = requireStaff_();
  if (!ghToken_()) return { ok: false, reason: "お知らせの削除には、GitHubの鍵（GITHUB_TOKEN）の設定が必要です。" };
  var d = newsRead_(), before = d.posts.length;
  var posts = d.posts.filter(function (x) { return x.id !== String(id || ""); });
  if (posts.length === before) return { ok: false, reason: "記事が見つかりません。画面を更新してください。" };
  var out = { _comment: "お知らせ・ブログ（管理画面の「お知らせ」から編集）。status:draft はサイトに出さない。", posts: newsSort_(posts) };
  ghCommit_("管理画面: お知らせを削除", [{ path: NEWS_PATH_, content: JSON.stringify(out, null, 2) + "\n" }]);
  logHistory_("NEWS", staff, "お知らせを削除", { id: id }, null);
  return { ok: true };
}
/* お知らせの写真（ブラウザで縮小済みの dataURL）を public/news-*.jpg に登録し、ファイル名を返す。 */
function adminNewsImageUpload(p) {
  requireStaff_();
  p = p || {};
  if (!ghToken_()) return { ok: false, reason: "写真の登録には、GitHubの鍵（GITHUB_TOKEN）の設定が必要です。" };
  var m = String(p.dataUrl || "").match(/^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+\/=]+)$/);
  if (!m) return { ok: false, reason: "画像の形式が読み取れませんでした（JPEG・PNG・WebPに対応）。" };
  if (m[2].length > 4 * 1024 * 1024) return { ok: false, reason: "画像が大きすぎます。" };
  var file = "news-" + Utilities.formatDate(new Date(), "Asia/Tokyo", "yyyyMMddHHmmss") + "-" +
    Math.random().toString(36).slice(2, 6) + "." + (m[1] === "jpeg" ? "jpg" : m[1]);
  ghCommit_("管理画面: お知らせの写真を追加", [{ path: "public/" + file, content: m[2], encoding: "base64" }]);
  return { ok: true, file: file };
}

/* ===================== セラピストの完全削除 =====================
   管理画面の「このセラピストを削除」から実行。元に戻せない。
   消すもの：
     ・プロフィール（「本日の出勤」シートの行）と、すべての出勤（「出勤情報」シート）
     ・予約台帳の予約（過去分を含む）と、その予約の履歴・精算、バック率
     ・予約履歴のうち、この人の出勤・プロフィール・バック率の記録
     ・サイトの写真ファイルと旧設定ファイル（therapist-details / photo-overrides）の記載、
       公開用データ（roster / schedule / guide.json）の記載
   安全装置：
     ・名前をそのまま入力しないと実行しない
     ・今日以降の有効な予約（仮予約・確定）が残っている間は削除しない（お客様への連絡漏れ防止）
   ※GitHub の変更履歴には過去の写真が残る（履歴の書き換えはしない）。
   ※削除の記録は「予約履歴」に件数だけ残す（名前・お客様情報は残さない）。 */
var PROFILE_LOG_TYPES_ = ["SHIFT", "PROFILE", "RATE", "SHIFTLINK"];

/* 予約履歴の「操作」欄の語（空白区切り）に名前がちょうど含まれるか（部分一致はしない）。 */
function logMentions_(action, name) {
  return String(action || "").split(/\s+/).indexOf(name) >= 0;
}
/* 削除対象を集める（シートは変更しない）。 */
function therapistDeletePlan_(name) {
  var plan = { name: name, ledgerRows: [], ids: {}, future: [], historyRows: [], settleRows: [], rateRows: [], shiftRows: [], profileRow: 0, photos: [] };
  var tid = resolveTherapistId_(name);
  var now = nowMs_();
  // 予約台帳
  var L = ledger_(), lv = L.getLastRow() > 1 ? L.getRange(2, 1, L.getLastRow() - 1, HEADER.length).getValues() : [];
  var c = colIndex_();
  lv.forEach(function (r, i) {
    var nm = String(r[c["担当者名"]]).trim(), id = String(r[c["担当者ID"]]).trim();
    if (nm !== name && !(id && id === String(tid) && tid !== "")) return;
    plan.ledgerRows.push(i + 2);
    plan.ids[String(r[c["予約ID"]])] = 1;
    var st = r[c["状態"]], end = Number(r[c["終了epoch"]]) || 0;
    if (ACTIVE_STATUSES.indexOf(st) >= 0 && end > now) plan.future.push({ start: fmtJst(Number(r[c["開始epoch"]]) || 0), course: String(r[c["コース"]] || "") });
  });
  // 予約履歴（この人の予約の履歴＋出勤・プロフィール・バック率の記録）
  var H = history_(), hv = H.getLastRow() > 1 ? H.getRange(2, 1, H.getLastRow() - 1, HISTORY_HEADER.length).getValues() : [];
  hv.forEach(function (r, i) {
    var bid = String(r[2]);
    if (plan.ids[bid] || (PROFILE_LOG_TYPES_.indexOf(bid) >= 0 && logMentions_(r[4], name))) plan.historyRows.push(i + 2);
  });
  // 精算・バック率（非公開ファイル）
  sheetObjs_(privSheet_(SETTLE_SHEET, SETTLE_HEADER)).forEach(function (o) {
    if (plan.ids[String(o["予約ID"])] || String(o["担当者名"]).trim() === name) plan.settleRows.push(o._row);
  });
  sheetObjs_(privSheet_(RATE_SHEET, RATE_HEADER)).forEach(function (o) {
    if (String(o["名前"]).trim() === name) plan.rateRows.push(o._row);
  });
  // シフト入力用URL（あれば無効化）
  plan.linkRows = sheetObjs_(privSheet_(SHIFT_LINK_SHEET, SHIFT_LINK_HEADER))
    .filter(function (o) { return String(o["名前"]).trim() === name; })
    .map(function (o) { return o._row; });
  // 出勤情報（過去分を含むすべて）
  var S = schedSheet_();
  for (var r = S.hi + 1; r < S.values.length; r++) {
    if (String(S.values[r][S.c.name]).trim() === name) plan.shiftRows.push(r + 1);
  }
  // プロフィール（本日の出勤）と写真
  var P = profileSheet_();
  if (P) {
    var ni = P.head.indexOf("名前"), pi = P.head.indexOf("写真");
    for (var k = P.hi + 1; k < P.values.length; k++) {
      if (String(P.values[k][ni]).trim() !== name) continue;
      plan.profileRow = k + 1;
      if (pi >= 0) plan.photos = String(P.values[k][pi] || "").split(";").map(function (x) { return x.trim(); }).filter(Boolean);
      break;
    }
  }
  return plan;
}
function planCounts_(plan) {
  return {
    bookings: plan.ledgerRows.length,
    history: plan.historyRows.length,
    settles: plan.settleRows.length,
    rates: plan.rateRows.length,
    shifts: plan.shiftRows.length,
    profile: plan.profileRow ? 1 : 0,
    photos: plan.photos.length,
  };
}
/* 行をまとめて削除（下の行から消して行番号のずれを防ぐ。連続する行は1回でまとめて消す）。 */
function deleteRows_(sh, rows) {
  var rs = rows.slice().sort(function (a, b) { return b - a; });
  for (var i = 0; i < rs.length; ) {
    var j = i;
    while (j + 1 < rs.length && rs[j + 1] === rs[j] - 1) j++;
    var top = rs[j], n = j - i + 1;
    if (n > 1 && typeof sh.deleteRows === "function") sh.deleteRows(top, n);
    else for (var k = i; k <= j; k++) sh.deleteRow(rs[k]);
    i = j + 1;
  }
}

/* 削除前の確認：消える件数と、残っている今日以降の予約。 */
function adminTherapistDeletePreview(name) {
  requireStaff_();
  name = String(name || "").trim();
  if (!name) return { ok: false, reason: "名前がありません。" };
  var plan = therapistDeletePlan_(name);
  var cnt = planCounts_(plan);
  if (!cnt.profile && !cnt.shifts && !cnt.bookings) return { ok: false, reason: name + " さんは名簿・出勤・予約のどこにも見つかりません。" };
  return jsonSafe_({ ok: true, name: name, counts: cnt, future: plan.future, hasToken: !!ghToken_() });
}

/* 削除の実行。p = {name, confirm}（confirm は画面で入力した名前）。 */
function adminTherapistDelete(p) {
  var staff = requireStaff_();
  p = p || {};
  var name = String(p.name || "").trim();
  if (!name) return { ok: false, reason: "名前がありません。" };
  if (String(p.confirm || "").trim() !== name) return { ok: false, reason: "確認のために入力した名前が一致しません。" };

  var res = withLock_(function () {
    var plan = therapistDeletePlan_(name);
    if (plan.future.length)
      return { ok: false, reason: "今日以降の予約が " + plan.future.length + " 件あります（" + plan.future.map(function (f) { return f.start; }).join("、") +
        "）。先に予約の変更・キャンセルをしてから削除してください。" };
    var cnt = planCounts_(plan);
    if (!cnt.profile && !cnt.shifts && !cnt.bookings) return { ok: false, reason: name + " さんは名簿・出勤・予約のどこにも見つかりません。" };
    deleteRows_(ledger_(), plan.ledgerRows);
    deleteRows_(history_(), plan.historyRows);
    deleteRows_(privSheet_(SETTLE_SHEET, SETTLE_HEADER), plan.settleRows);
    deleteRows_(privSheet_(RATE_SHEET, RATE_HEADER), plan.rateRows);
    deleteRows_(privSheet_(SHIFT_LINK_SHEET, SHIFT_LINK_HEADER), plan.linkRows || []);
    deleteRows_(schedSheet_().sh, plan.shiftRows);
    if (plan.profileRow) profileSheet_().sh.deleteRow(plan.profileRow);
    // 削除の記録は件数のみ（名前・お客様情報は残さない）
    logHistory_("THERAPIST", staff, "セラピストを削除", null, cnt);
    return { ok: true, counts: cnt, photos: plan.photos };
  });
  if (!res.ok) return res;
  // サイト側（写真ファイル・設定ファイル・公開用データ）の削除は時間がかかるため、
  // ここでは「後片付け待ち」に登録だけして、すぐに返す（画面が adminTherapistCleanup を続けて呼ぶ）。
  var note = "";
  if (ghToken_()) addPendingCleanup_({ name: name, photos: res.photos });
  else note = "シートからは削除しました。GitHubの鍵（GITHUB_TOKEN）が未設定のため、写真ファイルは削除できていません。サイトの表示からは数時間おきの自動更新で消えます。";
  return { ok: true, counts: res.counts, cleanup: !!ghToken_(), note: note };
}

/* ---- サイト側の後片付け（写真・データファイルの削除）。失敗しても次回に再試行できるよう保存しておく ---- */
var PENDING_CLEANUP_KEY_ = "PENDING_THERAPIST_CLEANUP";
function pendingCleanup_() {
  try { return JSON.parse(props_().getProperty(PENDING_CLEANUP_KEY_) || "[]") || []; } catch (e) { return []; }
}
function savePendingCleanup_(list) {
  if (list.length) props_().setProperty(PENDING_CLEANUP_KEY_, JSON.stringify(list));
  else props_().deleteProperty(PENDING_CLEANUP_KEY_);
}
function addPendingCleanup_(item) {
  var list = pendingCleanup_().filter(function (x) { return x && x.name !== item.name; });
  list.push(item);
  savePendingCleanup_(list);
}

/* 後片付けを実行（削除の直後と、管理画面を開いたときに呼ばれる）。待ちが無ければすぐ返す。 */
function adminTherapistCleanup() {
  requireStaff_();
  var list = pendingCleanup_();
  if (!list.length || !ghToken_()) return { ok: true, done: false, pending: list.length };
  var removed = 0;
  var sha = ghCommit_("管理画面: セラピストを削除", function () {
    var files = therapistRepoRemovals_(list);
    removed = files.filter(function (f) { return f.remove; }).length;
    return files;
  });
  if (!sha) ghDispatchDeploy_(); // 書き換えるファイルが無くても、シートから作り直す
  // 処理した分だけ待ちから外す（処理中に追加された分は残す）
  var names = list.map(function (x) { return x.name; });
  savePendingCleanup_(pendingCleanup_().filter(function (x) { return names.indexOf(x.name) < 0; }));
  return { ok: true, done: true, removedFiles: removed, deployed: true };
}

/* サイトのリポジトリから消すファイルと、書き換えるデータファイルの一覧。
   items = [{name, photos}]。GitHub への問い合わせはまとめて並列に送る。 */
function therapistRepoRemovals_(items) {
  var names = items.map(function (x) { return x.name; });
  var isDel = function (n) { return names.indexOf(n) >= 0; };
  var JSONS = [PHOTO_OV_PATH_, DETAILS_PATH_, "data/roster.json", "data/schedule.json", "data/guide.json"];
  var first = ghGetAll_(JSONS.map(contentsPath_).concat(["/commits?path=public&per_page=100&sha=" + encodeURIComponent(ghBranch_())]));
  var ov = repoJsonOf_(first[0]), det = repoJsonOf_(first[1]), roster = repoJsonOf_(first[2]), sched = repoJsonOf_(first[3]), guide = repoJsonOf_(first[4]);
  var commits = first[5].code === 200 && Array.isArray(first[5].json) ? first[5].json : [];

  // 写真の候補：シートの写真列＋旧上書きファイル＋管理画面からこの人の名前で追加した写真（保存しなかった分も）
  var cand = {};
  items.forEach(function (it) {
    (it.photos || []).forEach(function (f) { cand[String(f).trim()] = 1; });
    if (ov[it.name] != null) [].concat(ov[it.name]).forEach(function (f) { cand[String(f).trim()] = 1; });
  });
  var msgs = names.map(function (n) { return "管理画面: 写真を追加（" + String(n).slice(0, 20) + "）"; });
  var shas = commits.filter(function (cm) { return cm && cm.commit && msgs.indexOf(cm.commit.message) >= 0; }).map(function (cm) { return cm.sha; });
  if (shas.length) ghGetAll_(shas.map(function (h) { return "/commits/" + h; })).forEach(function (r) {
    ((r.json && r.json.files) || []).forEach(function (f) {
      var m = String(f.filename || "").match(/^public\/(therapist-[\w.\-]+)$/);
      if (m) cand[m[1]] = 1;
    });
  });
  // ほかの人が使っている写真は消さない
  var used = {};
  var P = profileSheet_();
  if (P) {
    var pi = P.head.indexOf("写真");
    if (pi >= 0) for (var k = P.hi + 1; k < P.values.length; k++) String(P.values[k][pi] || "").split(";").forEach(function (x) { if (x.trim()) used[x.trim()] = 1; });
  }
  Object.keys(ov).forEach(function (n) { if (!isDel(n)) [].concat(ov[n]).forEach(function (f) { used[String(f).trim()] = 1; }); });
  var photos = Object.keys(cand).filter(function (f) { return /^[\w.\-]+\.(jpe?g|png|webp)$/i.test(f) && !used[f]; }); // 外部URL・共有中は対象外

  var files = [];
  if (photos.length) ghGetAll_(photos.map(function (f) { return contentsPath_("public/" + f); })).forEach(function (r, i) {
    if (r.code === 200) files.push({ path: "public/" + photos[i], remove: true }); // 存在するファイルだけ削除
  });
  // 旧設定ファイルの記載
  if (names.some(function (n) { return ov[n] != null; })) {
    names.forEach(function (n) { delete ov[n]; });
    files.push({ path: PHOTO_OV_PATH_, content: JSON.stringify(ov, null, 2) + "\n" });
  }
  if (names.some(function (n) { return det[n] != null; })) {
    names.forEach(function (n) { delete det[n]; });
    files.push({ path: DETAILS_PATH_, content: JSON.stringify(det, null, 2) + "\n" });
  }
  // 公開用データ（取り込みに失敗したときの予備データ）からも消す
  var hit = function (x) { return x && isDel(x.name); };
  if (Array.isArray(roster) && roster.some(hit)) {
    files.push({ path: "data/roster.json", content: JSON.stringify(roster.filter(function (t) { return !hit(t); }), null, 2) + "\n" });
  }
  if (sched && Array.isArray(sched.days) && sched.days.some(function (d) { return (d.list || []).some(hit); })) {
    sched.days.forEach(function (d) { d.list = (d.list || []).filter(function (x) { return !hit(x); }); });
    files.push({ path: "data/schedule.json", content: JSON.stringify(sched, null, 2) + "\n" });
  }
  if (guide && Array.isArray(guide.areas) && guide.areas.some(function (a) { return (a.list || []).some(hit); })) {
    guide.areas.forEach(function (a) { a.list = (a.list || []).filter(function (x) { return !hit(x); }); });
    files.push({ path: "data/guide.json", content: JSON.stringify(guide, null, 2) + "\n" });
  }
  return files;
}

/* 「今すぐサイトに反映」：サイトの作り直しを開始（出勤やプロフィールをシートから取り込み直す）。 */
function adminDeployNow() {
  requireStaff_();
  if (!ghToken_()) return { ok: false, reason: "すぐに反映するには、GitHubの鍵（GITHUB_TOKEN）の設定が必要です。設定するまでは数時間おきの自動更新で反映されます。" };
  ghDispatchDeploy_();
  return { ok: true };
}
/* 直近のサイト更新の状況（反映中か・完了か）。 */
function adminDeployStatus() {
  requireStaff_();
  if (!ghToken_()) return { ok: false };
  var r = gh_("GET", "/actions/workflows/deploy.yml/runs?per_page=1");
  var run = (r.workflow_runs || [])[0];
  if (!run) return { ok: true, status: "none" };
  return { ok: true, status: run.status, conclusion: run.conclusion, startedAt: run.run_started_at || run.created_at };
}

/* ==========================================================================
 * 実績・バック計算（③）
 *   ・接客後に予約ごとの「精算」を入力（指名・延長・オプション・割引）→ 金額は自動計算
 *   ・セラピストごとのバック率（％）… コース料金＋延長にかける。指名料・オプションは全額セラピスト、
 *     割引はお店の負担（calcSettle 参照）
 *   ・集計は営業日ごと（朝6時前の開始は前日）＋月合計
 * シートはすべてお客様情報と同じ非公開ファイル（ledgerBook_）に置く。
 * ========================================================================== */
var SETTLE_SHEET = "精算";
var SETTLE_HEADER = [
  "予約ID", "営業日", "担当者名", "コース", "コース料金", "延長(回)", "延長料金", "指名", "指名料",
  "オプション", "オプション料金", "割引", "お支払い合計", "バック率(%)", "バック", "店取り分",
  "メモ", "入力者", "入力日時(JST)",
];
var RATE_SHEET = "バック率";
var RATE_HEADER = ["名前", "バック率(%)", "更新日時(JST)", "更新者"];
var PRICE_SHEET = "料金設定";
var PRICE_HEADER = ["区分", "名前", "金額"];
var PRICE_DEFAULTS_ = [
  ["延長", "延長30分", 6000],
  ["指名", "写真指名", 1000],
  ["指名", "本指名", 1000],
  ["指名", "姫指名", 2000],
  ["オプション", "パウダートリートメント", 1000],
  ["オプション", "ホイップトリートメント", 2000],
  ["オプション", "衣装チェンジA", 3000],
  ["オプション", "衣装チェンジB", 5000],
];

/* 非公開ファイルのシートを取得（無ければ見出し付きで作成。既存のシートは変更しない）。 */
function privSheet_(name, header, seed) {
  var b = ledgerBook_();
  var sh = b.getSheetByName(name);
  if (!sh) {
    sh = b.insertSheet(name);
    sh.appendRow(header);
    (seed || []).forEach(function (r) { sh.appendRow(r); });
    sh.setFrozenRows(1);
  }
  return sh;
}
function sheetObjs_(sh) {
  var v = sh.getDataRange().getValues();
  if (v.length < 2) return [];
  var head = v[0].map(function (x) { return String(x).trim(); });
  return v.slice(1).map(function (r, i) {
    var o = { _row: i + 2 };
    head.forEach(function (h, j) { if (h) o[h] = r[j]; });
    return o;
  });
}
/* 日付セル（文字列/Date）→ "2026/10/5" */
function bizStr_(v) {
  var x = cellStr_(v).match(/(\d{4})\/(\d{1,2})\/(\d{1,2})/);
  return x ? +x[1] + "/" + +x[2] + "/" + +x[3] : "";
}
function yenNum_(v) {
  return Math.max(0, Math.round(Number(String(v == null ? "" : v).replace(/[^\d.\-]/g, "")) || 0));
}

/* 料金設定シート（延長・指名・オプションの金額。シートで変更できる）。 */
function priceConfig_() {
  var cfg = { extend: { name: "延長30分", price: 6000 }, noms: [], options: [] };
  sheetObjs_(privSheet_(PRICE_SHEET, PRICE_HEADER, PRICE_DEFAULTS_)).forEach(function (o) {
    var kind = String(o["区分"] || "").trim(), name = String(o["名前"] || "").trim(), price = yenNum_(o["金額"]);
    if (!name) return;
    if (kind === "延長") cfg.extend = { name: name, price: price };
    else if (kind === "指名") cfg.noms.push({ name: name, price: price });
    else if (kind === "オプション") cfg.options.push({ name: name, price: price });
  });
  return cfg;
}

/* バック率 {名前: 率} */
function backRates_() {
  var m = {};
  sheetObjs_(privSheet_(RATE_SHEET, RATE_HEADER)).forEach(function (o) {
    var n = String(o["名前"] || "").trim(), r = String(o["バック率(%)"]).trim();
    if (n && r !== "" && !isNaN(Number(r))) m[n] = Number(r);
  });
  return m;
}
function setBackRate_(name, rate, staff) {
  var sh = privSheet_(RATE_SHEET, RATE_HEADER);
  var rows = sheetObjs_(sh);
  var now = Utilities.formatDate(new Date(), "Asia/Tokyo", "yyyy/MM/dd HH:mm:ss");
  var hit = rows.filter(function (o) { return String(o["名前"] || "").trim() === name; })[0];
  var before = hit ? hit["バック率(%)"] : null;
  if (hit) sh.getRange(hit._row, 1, 1, 4).setValues([[name, rate, now, staff]]);
  else sh.appendRow([name, rate, now, staff]);
  logHistory_("RATE", staff, "バック率 " + name, before == null ? null : { rate: before }, { rate: rate });
}
function parseRate_(v) {
  var s = String(v == null ? "" : v).trim();
  if (s === "" || isNaN(Number(s))) return null;
  var r = Number(s);
  return r >= 0 && r <= 100 ? Math.round(r * 10) / 10 : null;
}

/* 精算 {予約ID: 行オブジェクト} */
function settlements_() {
  var m = {};
  sheetObjs_(privSheet_(SETTLE_SHEET, SETTLE_HEADER)).forEach(function (o) {
    var id = String(o["予約ID"] || "").trim();
    if (id) m[id] = o;
  });
  return m;
}
function settleOut_(o) {
  if (!o) return null;
  return {
    therapistName: String(o["担当者名"] || ""), coursePrice: yenNum_(o["コース料金"]),
    extendCount: yenNum_(o["延長(回)"]), nom: String(o["指名"] || ""),
    options: String(o["オプション"] || "").split(";").map(function (x) { return x.trim(); }).filter(Boolean),
    optionFee: yenNum_(o["オプション料金"]),
    discount: yenNum_(o["割引"]), total: yenNum_(o["お支払い合計"]), back: yenNum_(o["バック"]),
    shop: Number(o["店取り分"]) || 0, rate: Number(o["バック率(%)"]) || 0, memo: String(o["メモ"] || ""),
    by: String(o["入力者"] || ""), at: cellStr_(o["入力日時(JST)"]), bizDate: bizStr_(o["営業日"]),
  };
}

/* 精算画面用：予約の内容・既存の精算・料金設定・セラピスト一覧・バック率。 */
function adminSettleGet(id) {
  requireStaff_();
  var r = readLedger_().filter(function (x) { return String(x.id) === String(id); })[0];
  if (!r) return { ok: false, reason: "予約が見つかりません。" };
  var rates = backRates_();
  return jsonSafe_({
    ok: true,
    booking: {
      id: r.id, status: r.status, statusLabel: STATUS_LABEL[r.status], therapistName: r.therapistName,
      start: fmtJst(r.startAt), course: r.course, price: yenNum_(r.price), customerName: r.customerName,
      bizDate: bizDateOf(r.startAt),
    },
    settle: settleOut_(settlements_()[String(r.id)]),
    config: priceConfig_(), names: therapistNames_(), rates: rates,
  });
}

/* 精算の保存（同じ予約は上書き）。金額はサーバーで計算し直す（画面の値は信用しない）。
   p = {id, therapistName, coursePrice, extendCount, nom, optionFee, optionNote, discount, memo, rate?}
   オプションは金額の自由入力（optionFee）＋内容（optionNote・任意）。
   旧画面の options:[名前]（料金設定シートの金額で計算）も引き続き受け付ける。
   rate を渡すと、その人のバック率も更新（未設定なら必須）。 */
function adminSettleSave(p) {
  var staff = requireStaff_();
  p = p || {};
  var name = String(p.therapistName || "").trim();
  if (!name || /おまかせ/.test(name)) return { ok: false, reason: "担当したセラピストを選んでください。" };
  var cfg = priceConfig_();
  var nom = String(p.nom || "").trim(), nomFee = 0;
  if (nom) {
    var nm = cfg.noms.filter(function (x) { return x.name === nom; })[0];
    if (!nm) return { ok: false, reason: "指名の種類が料金設定にありません：" + nom };
    nomFee = nm.price;
  }
  var opts, optFee = 0;
  if (p.optionFee != null && String(p.optionFee).trim() !== "") {
    // 自由入力：0〜100,000円の整数。内容は100文字まで（記録用）
    var of = Number(String(p.optionFee).replace(/[,，円\s]/g, ""));
    if (!isFinite(of) || of < 0 || of > 100000) return { ok: false, reason: "オプション料金は0〜100,000円の数字で入力してください。" };
    optFee = Math.round(of);
    opts = String(p.optionNote || "").replace(/[;\r\n\t]+/g, " ").trim().slice(0, 100);
    opts = opts ? [opts] : [];
  } else {
    opts = [].concat(p.options || []).map(function (x) { return String(x).trim(); }).filter(Boolean);
    for (var i = 0; i < opts.length; i++) {
      var op = cfg.options.filter(function (x) { return x.name === opts[i]; })[0];
      if (!op) return { ok: false, reason: "オプションが料金設定にありません：" + opts[i] };
      optFee += op.price;
    }
  }
  var ext = Math.round(Number(p.extendCount) || 0);
  if (ext < 0 || ext > 10) return { ok: false, reason: "延長の回数が不正です。" };
  var newRate = p.rate == null || String(p.rate).trim() === "" ? null : parseRate_(p.rate);
  if (p.rate != null && String(p.rate).trim() !== "" && newRate == null) return { ok: false, reason: "バック率は0〜100の数字で入力してください。" };

  return withLock_(function () {
    var r = readLedger_().filter(function (x) { return String(x.id) === String(p.id); })[0];
    if (!r) return { ok: false, reason: "予約が見つかりません。" };
    if (r.status !== "confirmed") return { ok: false, reason: "確定した予約だけ精算できます（現在：" + (STATUS_LABEL[r.status] || r.status) + "）。" };
    var rates = backRates_();
    if (newRate != null && newRate !== rates[name]) { setBackRate_(name, newRate, staff); rates[name] = newRate; }
    if (rates[name] == null) return { ok: false, reason: name + " さんのバック率が未設定です。" };
    var c = calcSettle({
      coursePrice: p.coursePrice == null || p.coursePrice === "" ? r.price : p.coursePrice,
      extendCount: ext, extendPrice: cfg.extend.price, nomFee: nomFee, optionFee: optFee,
      discount: p.discount, rate: rates[name],
    });
    var coursePrice = c.courseSales - cfg.extend.price * ext;
    var row = [
      String(r.id), "'" + bizDateOf(r.startAt), safeCell_(name), safeCell_(r.course), coursePrice, ext, cfg.extend.price * ext,
      nom, nomFee, safeCell_(opts.join(";")), optFee, c.discount, c.total, c.rate, c.back, c.shop,
      safeCell_(String(p.memo || "").slice(0, 500)), staff,
      Utilities.formatDate(new Date(), "Asia/Tokyo", "yyyy/MM/dd HH:mm:ss"),
    ];
    var sh = privSheet_(SETTLE_SHEET, SETTLE_HEADER);
    var old = settlements_()[String(r.id)];
    if (old) sh.getRange(old._row, 1, 1, row.length).setValues([row]);
    else sh.appendRow(row);
    logHistory_(r.id, staff, old ? "精算を修正" : "精算", old ? settleOut_(old) : null, { therapist: name, total: c.total, back: c.back });
    return { ok: true, total: c.total, back: c.back, shop: c.shop };
  });
}

function adminSettleDelete(id) {
  var staff = requireStaff_();
  return withLock_(function () {
    var old = settlements_()[String(id)];
    if (!old) return { ok: false, reason: "精算が見つかりません。" };
    privSheet_(SETTLE_SHEET, SETTLE_HEADER).deleteRow(old._row);
    logHistory_(String(id), staff, "精算を取り消し", settleOut_(old), null);
    return { ok: true };
  });
}

function adminSetBackRate(name, rate) {
  var staff = requireStaff_();
  name = String(name || "").trim();
  var r = parseRate_(rate);
  if (!name) return { ok: false, reason: "名前がありません。" };
  if (r == null) return { ok: false, reason: "バック率は0〜100の数字で入力してください。" };
  return withLock_(function () { setBackRate_(name, r, staff); return { ok: true, rate: r }; });
}

/* 月の実績・バック集計。month = "2026/10"。
   セラピストごとの合計と、営業日ごとの内訳、精算がまだの確定予約（終了済み）の一覧。 */
function adminPayroll(month) {
  requireStaff_();
  var m = String(month || "").match(/^(\d{4})\/(\d{1,2})$/);
  if (!m) return { ok: false, reason: "月の指定が不正です。" };
  var inMonth = function (d) { var x = String(d).match(/^(\d{4})\/(\d{1,2})\//); return x && +x[1] === +m[1] && +x[2] === +m[2]; };
  var rates = backRates_();
  var st = settlements_();
  var by = {}, tot = { count: 0, courseSales: 0, nomFee: 0, optionFee: 0, discount: 0, total: 0, back: 0, shop: 0 };
  var add = function (o, s) {
    o.count++;
    o.courseSales += s.courseSales; o.nomFee += s.nomFee; o.optionFee += s.optionFee;
    o.discount += s.discount; o.total += s.total; o.back += s.back; o.shop += s.shop;
  };
  var zero = function () { return { count: 0, courseSales: 0, nomFee: 0, optionFee: 0, discount: 0, total: 0, back: 0, shop: 0 }; };
  var ledger = readLedger_(), byId = {};
  ledger.forEach(function (r) { byId[String(r.id)] = r; });
  Object.keys(st).forEach(function (id) {
    var o = st[id], d = bizStr_(o["営業日"]);
    if (!inMonth(d)) return;
    var s = {
      courseSales: yenNum_(o["コース料金"]) + yenNum_(o["延長料金"]), nomFee: yenNum_(o["指名料"]),
      optionFee: yenNum_(o["オプション料金"]), discount: yenNum_(o["割引"]), total: yenNum_(o["お支払い合計"]),
      back: yenNum_(o["バック"]), shop: Number(o["店取り分"]) || 0,
    };
    var n = String(o["担当者名"] || "").trim();
    var t = by[n] || (by[n] = { name: n, rate: rates[n] == null ? null : rates[n], days: {}, items: [] });
    ["count", "courseSales", "nomFee", "optionFee", "discount", "total", "back", "shop"].forEach(function (k) { if (t[k] == null) t[k] = 0; });
    add(t, s);
    add(tot, s);
    add(t.days[d] || (t.days[d] = zero()), s);
    var b = byId[id];
    t.items.push({
      id: id, bizDate: d, start: b ? fmtJst(b.startAt) : "", course: String(o["コース"] || ""),
      customerName: b ? b.customerName : "", nom: String(o["指名"] || ""), options: String(o["オプション"] || ""),
      extendCount: yenNum_(o["延長(回)"]), total: s.total, back: s.back, shop: s.shop,
    });
  });
  var now = nowMs_();
  var unsettled = ledger.filter(function (r) {
    return r.status === "confirmed" && r.endAt && r.endAt <= now && !st[String(r.id)] && inMonth(bizDateOf(r.startAt));
  }).sort(function (a, b) { return a.startAt - b.startAt; }).map(function (r) {
    return { id: r.id, start: fmtJst(r.startAt), therapistName: r.therapistName, course: r.course, customerName: r.customerName };
  });
  var list = Object.keys(by).map(function (n) {
    var t = by[n];
    t.days = Object.keys(t.days).sort(function (a, b) { return normDate_(a) - normDate_(b); })
      .map(function (d) { var x = t.days[d]; x.date = d; return x; });
    t.items.sort(function (a, b) { return a.start < b.start ? -1 : 1; });
    return t;
  }).sort(function (a, b) { return b.total - a.total; });
  // バック率だけ設定されていて今月の実績が無い人も一覧に出す（率の確認・変更用）
  therapistNames_().concat(Object.keys(rates)).forEach(function (n) {
    if (n && !by[n] && !list.some(function (t) { return t.name === n; }))
      list.push({ name: n, rate: rates[n] == null ? null : rates[n], count: 0, courseSales: 0, nomFee: 0, optionFee: 0, discount: 0, total: 0, back: 0, shop: 0, days: [], items: [] });
  });
  return jsonSafe_({ ok: true, month: +m[1] + "/" + +m[2], therapists: list, totals: tot, unsettled: unsettled });
}

/* ==========================================================================
 * 会員制度（DIAMOND MEMBERSHIP）
 *   ・OPENING VIP：先着 VIP_CAPACITY 名（既定100）。募集 VIP_OPEN_AT〜VIP_CLOSE_AT、特典は無期限（VIP_VALID_UNTIL を設定した場合のみ、その日まで）。
 *     会員番号 001〜100 を登録完了順に発行（LockService で同時登録でも定員を超えない）。
 *   ・VIP募集の終了後（満員・期間終了）は、通常会員（番号 M0001〜）として無料登録を受け付ける。
 *   ・来店ランク：直近6か月の「精算」済み来店（有料施術の完了）を数える。予約のみ・キャンセルは含めない。
 *       0回=未付与 / 1〜2回=SILVER / 3〜5回=GOLD / 6回以上=DIAMOND。お客様は電話番号・メールで照合。
 *   ・会員情報は非公開ファイル（ledgerBook_）の「会員」シート。公開APIは人数（集計）と、
 *     本人だけが知る会員証キーでの照会のみ。メール・電話は返さない。
 *   Script Properties（任意）：VIP_OPEN_AT（既定 2026/10/10 00:00）VIP_CLOSE_AT（既定 2026/11/14 23:59）
 *     VIP_CAPACITY（既定 100）VIP_VALID_UNTIL（既定 空＝無期限）SITE_URL（会員証URL用）
 * ========================================================================== */
var MEMBER_SHEET = "会員";
var MEMBER_HEADER = [
  "会員番号", "種別", "登録日時(JST)", "ニックネーム", "メール", "電話", "規約同意", "お知らせ同意",
  "会員証キー", "状態", "冪等キー", "メモ", "更新日時(JST)", "最終操作者", "誕生月",
];

function vipCfg_() {
  var at = function (k, d) {
    var v = String(cfg_(k, d));
    var m = v.match(/(\d{4})\/(\d{1,2})\/(\d{1,2})(?:\s+(\d{1,2}):(\d{2}))?/);
    if (!m) return null;
    return parseJstDateTime(m[1] + "/" + m[2] + "/" + m[3], (m[4] || "0") + ":" + (m[5] || "00"));
  };
  var until = String(cfg_("VIP_VALID_UNTIL", "")).trim(); // 空＝無期限
  return {
    openAt: at("VIP_OPEN_AT", "2026/10/10 00:00"),
    closeAt: at("VIP_CLOSE_AT", "2026/11/14 23:59"),
    capacity: Math.max(1, parseInt(cfg_("VIP_CAPACITY", "100"), 10) || 100),
    validUntil: until,
    validUntilMs: until && at("VIP_VALID_UNTIL", until) != null ? at("VIP_VALID_UNTIL", until) + 24 * 3600 * 1000 - 1 : Infinity, // その日の終わりまで／空なら無期限
  };
}
function memberSheet_() {
  return privSheet_(MEMBER_SHEET, MEMBER_HEADER);
}
function members_() {
  return sheetObjs_(memberSheet_()).filter(function (o) { return String(o["会員番号"] || "").trim(); });
}
function vipCount_(list) {
  return (list || members_()).filter(function (o) { return o["種別"] === "VIP"; }).length;
}
/* 受付の状態：before（募集前）/ open（VIP受付中）/ full（満員）/ closed（期間終了） */
function vipPhase_(cfg, count, now) {
  if (now < cfg.openAt) return "before";
  if (now > cfg.closeAt) return "closed";
  if (count >= cfg.capacity) return "full";
  return "open";
}
function normEmail_(s) {
  return String(s || "").trim().toLowerCase();
}

/* 公開：VIPの受付状況（人数の集計のみ。個人情報なし）。30秒キャッシュ。 */
function vipStatusResponse_(p) {
  try {
    var cache = CacheService.getScriptCache();
    var hit = cache.get("vip_status");
    var s;
    if (hit) s = JSON.parse(hit);
    else {
      var cfg = vipCfg_(), count = vipCount_();
      s = {
        ok: true, count: count, capacity: cfg.capacity, remaining: Math.max(0, cfg.capacity - count),
        openAt: fmtJst(cfg.openAt), closeAt: fmtJst(cfg.closeAt), validUntil: cfg.validUntil,
      };
      cache.put("vip_status", JSON.stringify(s), 30);
    }
    var c2 = vipCfg_();
    s.phase = vipPhase_(c2, s.count, nowMs_());
    s.vipActive = nowMs_() <= c2.validUntilMs;
    return jsonp_(p.callback, s);
  } catch (err) {
    return jsonp_(p.callback, { ok: false, reason: "status error" });
  }
}

/* 公開：会員登録（VIP受付中はVIP、募集終了後は通常会員）。
   b = {nickname, email, tel?, agreeTerms:true, agreeMarketing:bool, idempotencyKey, website(ボット対策・空のはず)} */
function memberRegister_(b) {
  b = b || {};
  if (String(b.website || "").trim()) return { ok: false, reason: "送信できませんでした。" }; // ボット
  var nickname = String(b.nickname || "").replace(/\s+/g, " ").trim().slice(0, 20);
  var email = normEmail_(b.email);
  var tel = normTel_(fixTel_(b.tel));
  if (!nickname) return { ok: false, reason: "ニックネームを入力してください。" };
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 120) return { ok: false, reason: "メールアドレスを正しく入力してください。" };
  if (b.tel && !/^0\d{9,10}$/.test(tel)) return { ok: false, reason: "電話番号を正しく入力してください（任意）。" };
  if (b.agreeTerms !== true && b.agreeTerms !== "true") return { ok: false, reason: "利用規約・プライバシーポリシーへの同意が必要です。" };
  var bm = b.birthMonth == null || b.birthMonth === "" ? "" : parseInt(b.birthMonth, 10);
  if (bm !== "" && !(bm >= 1 && bm <= 12)) return { ok: false, reason: "誕生月が不正です。" };
  var idem = String(b.idempotencyKey || "").slice(0, 80);

  var cfg = vipCfg_();
  var res = withLock_(function () {
    var now = nowMs_();
    var list = members_();
    // 同じ送信の再送（二度押し等）は同じ結果を返す
    if (idem) {
      var same = list.filter(function (o) { return o["冪等キー"] === idem; })[0];
      if (same) return { ok: true, again: true, row: same };
    }
    var dup = list.filter(function (o) {
      if (o["状態"] === "取消") return false;
      if (normEmail_(o["メール"]) === email) return true;
      return tel && normTel_(fixTel_(o["電話"])) === tel;
    })[0];
    if (dup) return { ok: false, reason: "このメールアドレス（または電話番号）は、すでにご登録があります。会員証はご登録時のメールからご覧いただけます。", dupRow: dup };
    var count = vipCount_(list);
    var phase = vipPhase_(cfg, count, now);
    if (phase === "before") return { ok: false, reason: "会員登録の受付は " + fmtJst(cfg.openAt) + " から開始します。" };
    var kind = phase === "open" ? "VIP" : "MEMBER";
    var no;
    if (kind === "VIP") no = ("00" + (count + 1)).slice(-3);
    else {
      var n = list.filter(function (o) { return o["種別"] === "MEMBER"; }).length + 1;
      no = "M" + ("000" + n).slice(-4);
    }
    var key = Utilities.getUuid().replace(/-/g, "") + Utilities.getUuid().replace(/-/g, "").slice(0, 8);
    var ts = Utilities.formatDate(new Date(now), "Asia/Tokyo", "yyyy/MM/dd HH:mm:ss");
    var row = [
      "'" + no, kind, ts, safeCell_(nickname), email, tel ? "'" + tel : "", "同意", b.agreeMarketing === true || b.agreeMarketing === "true" ? "同意" : "",
      key, "有効", idem, "", ts, "web", bm,
    ];
    memberSheet_().appendRow(row);
    logHistory_("MEMBER", "web", (kind === "VIP" ? "VIP登録 No." : "会員登録 No.") + no, null, { no: no, kind: kind });
    var o = {};
    MEMBER_HEADER.forEach(function (h, i) { o[h] = String(row[i]).replace(/^'/, ""); });
    return { ok: true, row: o };
  });
  try { CacheService.getScriptCache().remove("vip_status"); } catch (e) {}
  if (!res.ok) return { ok: false, reason: res.reason, duplicate: !!res.dupRow };
  var r = res.row;
  var out = { ok: true, memberNo: String(r["会員番号"]).replace(/^'/, ""), kind: r["種別"], cardKey: r["会員証キー"], nickname: r["ニックネーム"], validUntil: cfg.validUntil };
  if (!res.again) sendMemberMail_(r, cfg);
  return out;
}

function cardUrl_(key) {
  return String(cfg_("SITE_URL", "https://aroma-daiamond.com/")).replace(/\/?$/, "/") + "membership/card/?k=" + encodeURIComponent(key);
}
function sendMemberMail_(r, cfg) {
  var vip = r["種別"] === "VIP";
  var no = String(r["会員番号"]).replace(/^'/, "");
  var lines = [
    r["ニックネーム"] + " 様",
    "",
    "AROMA DIAMOND の" + (vip ? "OPENING VIP 会員" : "会員") + "にご登録いただき、ありがとうございます。",
    "",
    "■ 会員番号：" + (vip ? "No." : "") + no,
  ];
  if (vip) {
    lines.push(cfg.validUntil
      ? "■ VIP特典の利用期間：2026年11月15日〜" + cfg.validUntil.replace(/^(\d{4})\/(\d{1,2})\/(\d{1,2})$/, "$1年$2月$3日")
      : "■ VIP特典：2026年11月15日から無期限でご利用いただけます");
  }
  lines.push(
    "■ デジタル会員証（ご本人専用のURLです。他の方には教えないでください）",
    cardUrl_(r["会員証キー"]),
    "",
    "ご来店時に会員証の画面をご提示ください。来店回数に応じて会員ランク（SILVER／GOLD／DIAMOND）が上がります。",
    "",
    "お問い合わせ：" + cfg_("STORE_TEL", "09043918013"),
    senderName_()
  );
  sendMail_(r["メール"], "【AROMA DIAMOND】" + (vip ? "VIP会員" : "会員") + "登録完了（No." + no + "）", lines.join("\n"));
  var store = storeEmail_();
  if (store) sendMail_(store, "[控え]" + (vip ? "VIP" : "会員") + "登録 No." + no, "ニックネーム: " + r["ニックネーム"] + "\n種別: " + r["種別"]);
}

/* 来店回数（直近6か月の精算済み＝有料施術の完了）。電話番号またはメールで照合。 */
function visitsByContact_(tel, email, nowMs) {
  tel = normTel_(fixTel_(tel));
  email = normEmail_(email);
  if (!tel && !email) return 0;
  var since = (nowMs || nowMs_()) - 183 * 24 * 3600 * 1000;
  var st = settlements_();
  var n = 0;
  readLedger_().forEach(function (r) {
    if (!st[String(r.id)] || !r.startAt || r.startAt < since) return;
    if ((tel && normTel_(r.tel) === tel) || (email && normEmail_(r.email) === email)) n++;
  });
  return n;
}
function rankOf_(visits) {
  if (visits >= 6) return "DIAMOND";
  if (visits >= 3) return "GOLD";
  if (visits >= 1) return "SILVER";
  return "";
}

/* 公開：会員証（本人だけが知るキーで照会）。メール・電話は返さない。 */
function memberCardResponse_(p) {
  try {
    var key = String(p.k || "");
    if (!/^[0-9a-f]{32,48}$/.test(key)) return jsonp_(p.callback, { ok: false, reason: "会員証が見つかりません。" });
    var m = members_().filter(function (o) { return o["会員証キー"] === key; })[0];
    if (!m || m["状態"] === "取消") return jsonp_(p.callback, { ok: false, reason: "会員証が見つかりません。" });
    var cfg = vipCfg_();
    var visits = visitsByContact_(m["電話"], m["メール"]);
    return jsonp_(p.callback, {
      ok: true,
      memberNo: String(m["会員番号"]).replace(/^'/, ""),
      kind: m["種別"],
      nickname: m["ニックネーム"],
      validUntil: cfg.validUntil,
      vipActive: m["種別"] === "VIP" && nowMs_() <= cfg.validUntilMs,
      visits: visits,
      rank: rankOf_(visits),
    });
  } catch (err) {
    return jsonp_(p.callback, { ok: false, reason: "会員証を読み込めませんでした。" });
  }
}

/* 管理：会員一覧（来店回数・ランクつき） */
function adminMembers() {
  requireStaff_();
  var cfg = vipCfg_();
  var list = members_();
  var st = settlements_();
  var since = nowMs_() - 183 * 24 * 3600 * 1000;
  var ledger = readLedger_().filter(function (r) { return st[String(r.id)] && r.startAt >= since; });
  var rows = list.map(function (m) {
    var tel = normTel_(fixTel_(m["電話"])), email = normEmail_(m["メール"]);
    var v = ledger.filter(function (r) { return (tel && normTel_(r.tel) === tel) || (email && normEmail_(r.email) === email); }).length;
    return {
      no: String(m["会員番号"]).replace(/^'/, ""), kind: m["種別"], registeredAt: cellStr_(m["登録日時(JST)"]),
      nickname: m["ニックネーム"], email: m["メール"], tel: fixTel_(m["電話"]), marketing: m["お知らせ同意"] === "同意",
      status: m["状態"] || "有効", memo: m["メモ"] || "", visits: v, rank: rankOf_(v), birthMonth: m["誕生月"] || "",
    };
  });
  var count = vipCount_(list);
  return jsonSafe_({
    ok: true, rows: rows,
    vip: { count: count, capacity: cfg.capacity, phase: vipPhase_(cfg, count, nowMs_()), openAt: fmtJst(cfg.openAt), closeAt: fmtJst(cfg.closeAt), validUntil: cfg.validUntil },
  });
}

/* 管理：会員の取消・復帰・メモ（履歴に記録）。p = {no, status?: "有効"|"取消", memo?} */
function adminMemberUpdate(p) {
  var staff = requireStaff_();
  p = p || {};
  return withLock_(function () {
    var sh = memberSheet_();
    var m = members_().filter(function (o) { return String(o["会員番号"]).replace(/^'/, "") === String(p.no); })[0];
    if (!m) return { ok: false, reason: "会員が見つかりません。" };
    var col = function (h) { return MEMBER_HEADER.indexOf(h) + 1; };
    var before = { status: m["状態"], memo: m["メモ"] };
    if (p.status) {
      if (["有効", "取消"].indexOf(p.status) < 0) return { ok: false, reason: "状態が不正です。" };
      sh.getRange(m._row, col("状態")).setValue(p.status);
    }
    if (p.memo != null) sh.getRange(m._row, col("メモ")).setValue(safeCell_(String(p.memo).slice(0, 300)));
    sh.getRange(m._row, col("更新日時(JST)")).setValue(Utilities.formatDate(new Date(), "Asia/Tokyo", "yyyy/MM/dd HH:mm:ss"));
    sh.getRange(m._row, col("最終操作者")).setValue(staff);
    logHistory_("MEMBER", staff, "会員情報の変更 No." + p.no, before, { status: p.status, memo: p.memo });
    try { CacheService.getScriptCache().remove("vip_status"); } catch (e) {}
    return { ok: true };
  });
}

/* 管理画面の予約一覧用：電話・メール → {visits, rank, vipNo}（直近6か月の精算済み来店） */
function memberInfoMap_(rows) {
  var out = {};
  try {
    var st = settlements_();
    var since = nowMs_() - 183 * 24 * 3600 * 1000;
    var cnt = {};
    rows.forEach(function (r) {
      if (!st[String(r.id)] || !r.startAt || r.startAt < since) return;
      var t = normTel_(r.tel), e = normEmail_(r.email);
      if (t) cnt["t:" + t] = (cnt["t:" + t] || 0) + 1;
      else if (e) cnt["e:" + e] = (cnt["e:" + e] || 0) + 1;
    });
    var vip = {};
    members_().forEach(function (m) {
      if (m["状態"] === "取消") return;
      var no = String(m["会員番号"]).replace(/^'/, "");
      var t = normTel_(fixTel_(m["電話"])), e = normEmail_(m["メール"]);
      if (t) vip["t:" + t] = { no: no, kind: m["種別"] };
      if (e) vip["e:" + e] = { no: no, kind: m["種別"] };
    });
    rows.forEach(function (r) {
      var t = normTel_(r.tel), e = normEmail_(r.email);
      var v = (t && cnt["t:" + t]) || (e && cnt["e:" + e]) || 0;
      var mem = (t && vip["t:" + t]) || (e && vip["e:" + e]) || null;
      out[r.id] = { visits: v, rank: rankOf_(v), memberNo: mem ? mem.no : "", memberKind: mem ? mem.kind : "" };
    });
  } catch (e) {}
  return out;
}

/* ---------- 出力ヘルパー ---------- */
function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(
    ContentService.MimeType.JSON
  );
}
function jsonp_(cb, obj) {
  var s = JSON.stringify(obj);
  return cb
    ? ContentService.createTextOutput(cb + "(" + s + ")").setMimeType(
        ContentService.MimeType.JAVASCRIPT
      )
    : ContentService.createTextOutput(s).setMimeType(ContentService.MimeType.JSON);
}

/* ---------- 移行・バックアップ ---------- */
/* 既存「予約」「LINE予約」タブを新台帳へ移行する（元タブは消さない）。
 * 1) バックアップを作成 2) 既存行を台帳スキーマへ変換して追記（冪等キーで重複回避）。
 * 変換できない行はスキップしログに残す。dryRun=true で件数のみ確認。 */
function migrateFromLegacy(opts) {
  requireStaff_();
  var o = opts || {};
  var dryRun = !!o.dryRun;
  var report = { backup: null, scanned: 0, migrated: 0, skipped: 0, details: [] };

  if (!dryRun) report.backup = backupBook_();

  var existingKeys = {};
  readLedger_().forEach(function (r) {
    if (r.idempotencyKey) existingKeys[r.idempotencyKey] = 1;
  });

  // 「予約」(WEB) タブ：受付日時,希望日,予約時間,コース,料金,セラピスト,お名前,…,状態,キー,予約日時
  _migrateSheet_("予約", SOURCE.WEB, existingKeys, report, dryRun);
  // 「LINE予約」タブ
  _migrateSheet_("LINE予約", SOURCE.LINE, existingKeys, report, dryRun);

  return report;
}

function _migrateSheet_(sheetName, source, existingKeys, report, dryRun) {
  var sh = ledgerBook_().getSheetByName(sheetName) || book_().getSheetByName(sheetName);
  if (!sh || sh.getLastRow() < 2) return;
  var v = sh.getDataRange().getValues();
  var head = v[0].map(function (x) {
    return String(x).trim();
  });
  var idx = function (names) {
    for (var k = 0; k < names.length; k++) {
      var i = head.indexOf(names[k]);
      if (i >= 0) return i;
    }
    return -1;
  };
  var ci = {
    date: idx(["希望日", "日付"]),
    time: idx(["予約時間", "時間"]),
    course: idx(["コース"]),
    price: idx(["料金"]),
    ther: idx(["セラピスト", "担当者", "名前"]),
    name: idx(["お名前", "氏名"]),
    tel: idx(["電話"]),
    email: idx(["メール"]),
    state: idx(["状態"]),
    recv: idx(["受付日時"]),
  };
  for (var i = 1; i < v.length; i++) {
    report.scanned++;
    var row = v[i];
    var dateStr = ci.date >= 0 ? dateCell_(row[ci.date]) : "";
    var timeStr = ci.time >= 0 ? timeCell_(row[ci.time]) : "";
    var therapist = ci.ther >= 0 ? String(row[ci.ther]).trim() : "";
    // 希望日が "9/16(水)" の場合は年を補完できないためスキップ（手動対応）
    var startMs = parseJstDateTime(normalizeLegacyDate_(dateStr), timeStr);
    if (startMs == null || !therapist) {
      report.skipped++;
      report.details.push({ sheet: sheetName, row: i + 1, reason: "日付/時刻/担当者を解釈できず" });
      continue;
    }
    var course = ci.course >= 0 ? String(row[ci.course]).trim() : "";
    var dur = courseDurationMin(course);
    var idem = makeIdempotencyKey({
      source: source,
      therapistId: therapist,
      startMs: startMs,
      tel: ci.tel >= 0 ? row[ci.tel] : "",
      email: ci.email >= 0 ? row[ci.email] : "",
      course: course,
    });
    if (existingKeys[idem]) {
      report.skipped++;
      continue;
    }
    var legacyState = ci.state >= 0 ? String(row[ci.state]).trim() : "";
    var status =
      /キャンセル/.test(legacyState) ? STATUS.CANCELLED :
      /確定/.test(legacyState) ? STATUS.CONFIRMED : STATUS.TENTATIVE;
    if (dryRun) {
      report.migrated++;
      existingKeys[idem] = 1;
      continue;
    }
    var nowStr = Utilities.formatDate(new Date(), "Asia/Tokyo", "yyyy/MM/dd HH:mm:ss");
    appendRow_({
      id: genId_("MG"),
      source: source,
      status: status,
      therapistId: therapist,
      therapistName: therapist,
      startAt: startMs,
      endAt: startMs + dur * 60000,
      durationMin: dur,
      course: course,
      price: ci.price >= 0 ? row[ci.price] : "",
      customerName: ci.name >= 0 ? row[ci.name] : "",
      tel: ci.tel >= 0 ? row[ci.tel] : "",
      email: ci.email >= 0 ? row[ci.email] : "",
      lineUserId: "",
      tentativeExpireAt: "",
      confirmToken: "",
      idempotencyKey: idem,
      staffMemo: "移行(" + sheetName + ")",
      createdAt: ci.recv >= 0 ? dateCell_(row[ci.recv]) : nowStr,
      updatedAt: nowStr,
      updatedBy: "migration",
    });
    existingKeys[idem] = 1;
    report.migrated++;
  }
}

/* 旧「9/16(水)」形式の日付に年を補う（現在年。年跨ぎは手動確認）。 */
function normalizeLegacyDate_(s) {
  var str = String(s || "").trim();
  if (/^\d{4}\/\d{1,2}\/\d{1,2}/.test(str)) return str;
  var m = str.match(/(\d{1,2})\/(\d{1,2})/);
  if (!m) return "";
  var y = new Date().getFullYear();
  return y + "/" + (+m[1]) + "/" + (+m[2]);
}

/* ---------- お客様情報を非公開ファイルへ移す（エディタから実行） ----------
   サイトはスプレッドシートを「リンクを知っている全員」に共有して読み込んでいるため、
   同じファイルにある予約台帳などのお客様情報も、ファイルIDを知る人に読めてしまう。
   そこで、お客様情報を含むシートだけを、誰とも共有しない別ファイルへ移す。
   手順1 privateBookStep1_copy  : 新しい非公開ファイルを作ってコピーし、LEDGER_SHEET_ID を設定
   手順2 privateBookStep2_remove: コピーを確認したあと、元ファイルからそのシートを削除 */
var PRIVATE_TABS_ = [LEDGER_SHEET, HISTORY_SHEET, "予約", "LINE予約"];
function privateBookStep1_copy() {
  requireStaff_();
  var src = book_();
  if (cfg_("LEDGER_SHEET_ID", "")) {
    Logger.log("すでに LEDGER_SHEET_ID が設定済みです: " + ledgerBook_().getUrl());
    return;
  }
  var dst = SpreadsheetApp.create("AROMA DIAMOND 予約台帳（非公開・共有しない）");
  var report = [];
  PRIVATE_TABS_.forEach(function (name) {
    var sh = src.getSheetByName(name);
    if (!sh) return;
    var copy = sh.copyTo(dst);
    copy.setName(name);
    var ok = copy.getLastRow() === sh.getLastRow() && copy.getLastColumn() === sh.getLastColumn();
    report.push(name + ": " + sh.getLastRow() + "行 → コピー" + (ok ? "OK" : "【行数が一致しません】"));
    if (!ok) throw new Error("コピーの行数が一致しません: " + name);
  });
  // 新規作成時の空シート「シート1」を削除
  dst.getSheets().forEach(function (sh) {
    if (PRIVATE_TABS_.indexOf(sh.getName()) < 0 && dst.getSheets().length > 1) dst.deleteSheet(sh);
  });
  props_().setProperty("LEDGER_SHEET_ID", dst.getId());
  report.forEach(function (x) {
    Logger.log(x);
  });
  Logger.log("新しい非公開ファイル: " + dst.getUrl());
  Logger.log("以降、予約台帳・予約履歴はこのファイルに読み書きします。中身を確認したら privateBookStep2_remove を実行してください。");
}
function privateBookStep2_remove() {
  requireStaff_();
  var lid = cfg_("LEDGER_SHEET_ID", "");
  if (!lid || lid === sheetId_()) throw new Error("先に privateBookStep1_copy を実行してください。");
  var src = book_(),
    dst = ledgerBook_();
  PRIVATE_TABS_.forEach(function (name) {
    var a = src.getSheetByName(name),
      b = dst.getSheetByName(name);
    if (!a) return;
    if (!b) throw new Error("非公開ファイルに「" + name + "」がありません。削除を中止しました。");
    // 移動後に元ファイルへ書かれた行（旧システム等）があれば、削除せず止める
    if (a.getLastRow() > b.getLastRow())
      throw new Error("元ファイルの「" + name + "」に、コピー後の追記があります（" + a.getLastRow() + "行 > " + b.getLastRow() + "行）。削除を中止しました。");
    src.deleteSheet(a);
    Logger.log("元ファイルから削除: " + name);
  });
  Logger.log("完了。公開用ファイルには、お客様情報のシートは残っていません。");
}

/* エディタの「実行」から呼ぶための移行ラッパー（引数を渡せないため）。
   migrateDry: 書き込みなしで件数を確認 / migrateRun: バックアップ後に移行（再実行しても重複しない）。 */
function migrateDry() {
  Logger.log(JSON.stringify(migrateFromLegacy({ dryRun: true }), null, 2));
}
function migrateRun() {
  Logger.log(JSON.stringify(migrateFromLegacy({ dryRun: false }), null, 2));
}

/* ブック全体を複製してバックアップ（移行前の安全策）。 */
function backupBook_() {
  var ids = [sheetId_()];
  var lid = cfg_("LEDGER_SHEET_ID", "");
  if (lid && lid !== ids[0]) ids.push(lid);
  var out = ids.map(function (id) {
    var f = DriveApp.getFileById(id);
    var name = f.getName() + " バックアップ " + Utilities.formatDate(new Date(), "Asia/Tokyo", "yyyyMMdd_HHmmss");
    var copy = f.makeCopy(name);
    return { id: copy.getId(), name: name, url: copy.getUrl() };
  });
  return out.length === 1 ? out[0] : out;
}

/* ---------- セットアップ・検証補助 ---------- */
/* 初期セットアップ：シート作成＋期限切れトリガー登録。一度だけ実行。 */
function setup() {
  ledger_();
  history_();
  // 5分おきに期限切れ解放
  var exists = ScriptApp.getProjectTriggers().some(function (t) {
    return t.getHandlerFunction() === "expireTentatives";
  });
  if (!exists) {
    ScriptApp.newTrigger("expireTentatives").timeBased().everyMinutes(5).create();
  }
  return "setup done";
}

/* テスト用台帳でひと通り検証（TEST_MODE推奨）。本番台帳では実行しないこと。 */
function selfTest() {
  var date = Utilities.formatDate(new Date(Date.now() + 86400000), "Asia/Tokyo", "yyyy/M/d");
  var a = createBooking({ source: "電話", therapistName: "テスト太郎", dateStr: date, timeLabel: "14:00", course: "90分コース", price: 18000, customerName: "検証", tel: "000", asConfirmed: true });
  var b = createBooking({ source: "WEB", therapistName: "テスト太郎", dateStr: date, timeLabel: "15:00", course: "90分コース", price: 18000, customerName: "重複", tel: "111" });
  var c = createBooking({ source: "WEB", therapistName: "テスト太郎", dateStr: date, timeLabel: "14:00", course: "90分コース", price: 18000, customerName: "検証", tel: "000", asConfirmed: true }); // 冪等で重複なし
  return { create_confirmed: a, overlap_rejected: b, idempotent: c };
}

/* ================================================================
   ご意見フォーム（サイトの /feedback/）
   ・店舗アドレス（STORE_EMAIL／OWNER_EMAIL）へメールし、お客様情報用のブック（ledgerBook_）の
     「ご意見」シートに1件1行で記録する（公開用の出勤シートのブックには書かない）。
   ・記入内容はログに出さない。いたずら対策として、隠し項目（website）が埋まっていたら
     受け付けたふりをして捨て、同じ内容の連続送信と短時間の大量送信を断る。
   ================================================================ */
var FEEDBACK_SHEET = "ご意見";
var FEEDBACK_LEVELS = ["とても満足", "満足", "普通", "不満", "とても不満"];
var FEEDBACK_ITEMS = [
  ["treatment", "施術"],
  ["service", "サービス"],
  ["therapist", "セラピスト"],
  ["clean", "お店の清潔感"],
  ["phone", "電話受付"],
];
var FEEDBACK_HEAD = ["受付日時", "お名前", "来店日", "担当セラピスト", "コース"]
  .concat(FEEDBACK_ITEMS.map(function (x) { return x[1]; }))
  .concat(["よかった点・悪かった点"]);

function feedbackClean_(v, max) {
  return String(v == null ? "" : v).replace(/\r\n?/g, "\n").replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, "").trim().slice(0, max);
}

function feedbackSubmit_(b) {
  b = b || {};
  if (String(b.website || "").trim()) return { ok: true }; // 隠し項目が埋まっている＝自動投稿。記録しない
  var name = feedbackClean_(b.name, 30);
  var date = feedbackClean_(b.visitDate, 10);
  var th = feedbackClean_(b.therapist, 30);
  var course = feedbackClean_(b.course, 40);
  var comment = feedbackClean_(b.comment, 2000);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return { ok: false, reason: "来店日を選んでください。" };
  if (!th) return { ok: false, reason: "担当セラピストを選んでください。" };
  var r = b.ratings || {};
  var levels = [];
  for (var i = 0; i < FEEDBACK_ITEMS.length; i++) {
    var lv = String(r[FEEDBACK_ITEMS[i][0]] || "");
    if (FEEDBACK_LEVELS.indexOf(lv) < 0) return { ok: false, reason: FEEDBACK_ITEMS[i][1] + "についての評価を選んでください。" };
    levels.push(lv);
  }

  // 連続送信の制限（同じ内容は10分間1回・全体で10分間に30件まで）
  var cache = CacheService.getScriptCache();
  var digest = keyHash_([name, date, th, course, levels.join(","), comment].join("\u0001"));
  if (cache.get("fb:" + digest)) return { ok: true, duplicate: true };
  var count = Number(cache.get("fb:count") || 0);
  if (count >= 30) return { ok: false, reason: "ただいま送信が混み合っています。時間をおいてもう一度お試しください。" };

  var now = Utilities.formatDate(new Date(nowMs_()), "Asia/Tokyo", "yyyy/MM/dd HH:mm");
  var row = [now, name, date, th, course].concat(levels).concat([comment]);
  var saved = withLock_(function () {
    var bk = ledgerBook_();
    var sh = bk.getSheetByName(FEEDBACK_SHEET);
    if (!sh) {
      sh = bk.insertSheet(FEEDBACK_SHEET);
      sh.appendRow(FEEDBACK_HEAD);
      sh.setFrozenRows(1);
    }
    sh.appendRow(row.map(safeCell_));
    return true;
  });

  var lines = ["サイトの「ご意見フォーム」から届きました。", "", "受付日時：" + now, "お名前：" + (name || "（未記入）"), "来店日：" + date, "担当セラピスト：" + th, "コース：" + (course || "（未選択）"), ""];
  for (var j = 0; j < FEEDBACK_ITEMS.length; j++) lines.push(FEEDBACK_ITEMS[j][1] + "について：" + levels[j]);
  lines.push("", "よかった点・悪かった点：", comment || "（未記入）", "", "※「" + FEEDBACK_SHEET + "」シートにも記録しています。");
  var mailed = sendMail_(storeEmail_(), "【ご意見】" + th + "／来店日 " + date, lines.join("\n"), { noLogBody: true });

  cache.put("fb:" + digest, "1", 600);
  cache.put("fb:count", String(count + 1), 600);
  return { ok: !!saved, mailed: !!mailed };
}


/* ================================================================
   お客様アンケート（サイトの /survey/。URLを知っている人だけが開くページ。2026-12-08 オーナーの指示）
   ・回答すると、次回使える2,000円OFFのクーポン番号を1人ずつ発行して画面に出す
     （条件：次回のご来店・回答日から60日以内・90分以上のコース・他の割引と併用不可・1回限り）
   ・回答とクーポンは、お客様情報用のブック（ledgerBook_）の「アンケート」シートに1件1行で記録（公開ブックには書かない）
   ・同じ電話番号・同じ来店日の回答は1回分のクーポンだけ（もう一度送ると同じ番号を返す）
   ・管理画面の「アンケート」で回答の一覧・平均点を見て、受付でクーポン番号を「使用済み」にできる
   ・記入内容はログに出さない。いたずら対策：隠し項目（website）・同じ内容の連続送信・短時間の大量送信を断る
   ================================================================ */
var SURVEY_SHEET = "アンケート";
var SURVEY_COUPON = { amount: 2000, days: 60, minCourseMin: 90 };
var SURVEY_SCORES = [
  ["overall", "総合満足度"],
  ["skill", "施術（技術・力加減）"],
  ["manner", "接客・会話"],
  ["room", "ルームの清潔感・雰囲気"],
  ["reception", "受付・ご案内"],
  ["price", "料金の満足感"],
];
var SURVEY_AGAIN = ["ぜひまた利用したい", "機会があれば利用したい", "わからない", "利用しないと思う"];
var SURVEY_NEXT = ["同じセラピストを指名したい", "ほかのセラピストも試したい", "まだ決めていない"];
var SURVEY_FROM = ["エステ魂", "駅ちか", "エステ番長", "エステラブ", "メンズエステランキング", "リラクシィ", "公式サイト", "X（旧Twitter）", "知人の紹介", "その他"];
var SURVEY_HEAD = ["受付日時", "クーポン番号", "有効期限", "使用日", "使用メモ", "お名前", "電話番号", "来店日", "担当セラピスト", "コース"]
  .concat(SURVEY_SCORES.map(function (x) { return x[1]; }))
  .concat(["また利用したいか", "次回の希望", "知ったきっかけ", "おすすめ度（0〜10）", "良かった点", "改善してほしい点", "セラピストへのメッセージ"]);
var SURVEY_COL = {}; SURVEY_HEAD.forEach(function (h, i) { SURVEY_COL[h] = i; });

function surveyCellDay_(v) { return v instanceof Date ? Utilities.formatDate(v, "Asia/Tokyo", "yyyy-MM-dd") : String(v == null ? "" : v).replace(/\//g, "-"); }
function surveyTelDigits_(v) { return String(v == null ? "" : v).replace(/[^\d]/g, "").slice(0, 15); }
function surveyDayStr_(ms) { return Utilities.formatDate(new Date(ms), "Asia/Tokyo", "yyyy-MM-dd"); }
/* クーポン番号：まぎらわしい文字（0/O・1/I など）を除いた英数字8桁。「AD-XXXX-XXXX」 */
function surveyNewCode_(taken) {
  var A = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  for (var t = 0; t < 20; t++) {
    var u = Utilities.getUuid().replace(/-/g, ""), c = "";
    for (var i = 0; i < 8; i++) c += A.charAt(parseInt(u.substr(i * 2, 2), 16) % A.length);
    var code = "AD-" + c.slice(0, 4) + "-" + c.slice(4);
    if (!taken[code]) return code;
  }
  throw new Error("クーポン番号を作れませんでした");
}
function surveyBook_() {
  var bk = ledgerBook_();
  var sh = bk.getSheetByName(SURVEY_SHEET);
  if (!sh) { sh = bk.insertSheet(SURVEY_SHEET); sh.appendRow(SURVEY_HEAD); sh.setFrozenRows(1); }
  return sh;
}
function surveyCouponText_(code, until) {
  return "クーポン番号 " + code + "（" + until.replace(/-/g, "/") + "まで）次回のご来店で、" + SURVEY_COUPON.minCourseMin + "分以上のコースが" + SURVEY_COUPON.amount.toLocaleString() + "円OFF。ご予約時に番号をお伝えください。他の割引との併用はできません。1回限り有効です。";
}

function surveySubmit_(b) {
  b = b || {};
  if (String(b.website || "").trim()) return { ok: true, code: "", until: "" }; // 自動投稿。記録しない
  var c = feedbackClean_;
  var name = c(b.name, 30), tel = surveyTelDigits_(b.tel), date = c(b.visitDate, 10), th = c(b.therapist, 30), course = c(b.course, 40);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return { ok: false, reason: "ご来店日を選んでください。" };
  if (date > surveyDayStr_(nowMs_() + 6 * 3600e3)) return { ok: false, reason: "ご来店日が先の日付になっています。" };
  if (!th) return { ok: false, reason: "担当セラピストを選んでください。" };
  if (tel.length < 10 || tel.length > 11) return { ok: false, reason: "電話番号を正しく入力してください（クーポンの確認に使います）。" };
  if (!b.agree) return { ok: false, reason: "個人情報の取り扱いに同意してください。" };
  var r = b.scores || {}, scores = [];
  for (var i = 0; i < SURVEY_SCORES.length; i++) {
    var v = Number(r[SURVEY_SCORES[i][0]]);
    if (!(v >= 1 && v <= 5 && Math.floor(v) === v)) return { ok: false, reason: SURVEY_SCORES[i][1] + "の評価を選んでください。" };
    scores.push(v);
  }
  var again = SURVEY_AGAIN.indexOf(b.again) >= 0 ? b.again : "";
  if (!again) return { ok: false, reason: "また利用したいかを選んでください。" };
  var next = SURVEY_NEXT.indexOf(b.next) >= 0 ? b.next : "";
  var from = (Array.isArray(b.from) ? b.from : []).filter(function (x) { return SURVEY_FROM.indexOf(x) >= 0; }).join("・");
  var nps = b.nps === "" || b.nps == null ? "" : Number(b.nps);
  if (nps !== "" && !(nps >= 0 && nps <= 10 && Math.floor(nps) === nps)) nps = "";
  var good = c(b.good, 1000), improve = c(b.improve, 1000), msg = c(b.message, 500);

  var cache = CacheService.getScriptCache();
  var count = Number(cache.get("sv:count") || 0);
  if (count >= 30) return { ok: false, reason: "ただいま送信が混み合っています。時間をおいてもう一度お試しください。" };

  var res = withLock_(function () {
    var sh = surveyBook_();
    var rows = sh.getLastRow() > 1 ? sh.getRange(2, 1, sh.getLastRow() - 1, SURVEY_HEAD.length).getValues() : [];
    var taken = {};
    for (var k = 0; k < rows.length; k++) {
      var code0 = String(rows[k][SURVEY_COL["クーポン番号"]]);
      taken[code0] = 1;
      // 同じ電話番号・同じ来店日なら、前に発行した番号を返す（1回のご来店に1枚）
      if (surveyTelDigits_(rows[k][SURVEY_COL["電話番号"]]) === tel && surveyCellDay_(rows[k][SURVEY_COL["来店日"]]) === date) {
        return { code: code0, until: surveyCellDay_(rows[k][SURVEY_COL["有効期限"]]), duplicate: true };
      }
    }
    var code = surveyNewCode_(taken);
    var until = surveyDayStr_(nowMs_() + SURVEY_COUPON.days * 86400000);
    var now = Utilities.formatDate(new Date(nowMs_()), "Asia/Tokyo", "yyyy/MM/dd HH:mm");
    // 日付・電話番号は文字列のまま保存する（' を付けないと、シートが日付・数値に変えてしまう）
    var row = [now, code, "'" + until, "", "", name, "'" + tel, "'" + date, th, course].concat(scores).concat([again, next, from, nps, good, improve, msg]);
    sh.appendRow(row.map(function (x) { return typeof x !== "string" || x.charAt(0) === "'" ? x : safeCell_(x); })); // 点数は数のまま
    return { code: code, until: until, duplicate: false, now: now };
  });

  if (!res.duplicate) {
    var lines = ["サイトの「お客様アンケート」に回答が届きました（クーポンを発行しました）。", "", "受付日時：" + res.now, "クーポン番号：" + res.code + "（" + res.until + "まで）",
      "来店日：" + date, "担当セラピスト：" + th, "コース：" + (course || "（未選択）"), ""];
    for (var j = 0; j < SURVEY_SCORES.length; j++) lines.push(SURVEY_SCORES[j][1] + "：" + scores[j] + " / 5");
    lines.push("また利用したいか：" + again, "次回の希望：" + (next || "（未選択）"), "知ったきっかけ：" + (from || "（未選択）"), "おすすめ度：" + (nps === "" ? "（未選択）" : nps + " / 10"),
      "", "良かった点：", good || "（未記入）", "", "改善してほしい点：", improve || "（未記入）", "", "セラピストへのメッセージ：", msg || "（未記入）",
      "", "※お名前・電話番号は「" + SURVEY_SHEET + "」シートと管理画面の「アンケート」でご確認ください。");
    sendMail_(storeEmail_(), "【アンケート】" + th + "／来店日 " + date + "／総合 " + scores[0], lines.join("\n"), { noLogBody: true });
    cache.put("sv:count", String(count + 1), 600);
  }
  return { ok: true, code: res.code, until: res.until, duplicate: res.duplicate, amount: SURVEY_COUPON.amount, minCourseMin: SURVEY_COUPON.minCourseMin };
}

/* 管理画面：回答の一覧（新しい順）と平均点。お客様の連絡先は管理画面の中だけで扱う */
function adminSurveyList() {
  requireStaff_();
  var bk = ledgerBook_(), sh = bk.getSheetByName(SURVEY_SHEET);
  if (!sh || sh.getLastRow() < 2) return jsonSafe_({ ok: true, rows: [], avg: {}, count: 0, items: SURVEY_SCORES });
  var head = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0].map(String);
  var vals = sh.getRange(2, 1, sh.getLastRow() - 1, sh.getLastColumn()).getValues();
  var col = function (h) { return head.indexOf(h); };
  var fmt = function (v) { return v instanceof Date ? Utilities.formatDate(v, "Asia/Tokyo", "yyyy/MM/dd HH:mm") : String(v == null ? "" : v); };
  var day = function (v) { return v instanceof Date ? Utilities.formatDate(v, "Asia/Tokyo", "yyyy-MM-dd") : String(v == null ? "" : v).replace(/\//g, "-"); };
  var sum = {}, n = 0;
  var rows = vals.map(function (v, i) {
    var o = { row: i + 2, at: fmt(v[col("受付日時")]), code: fmt(v[col("クーポン番号")]), until: day(v[col("有効期限")]), usedAt: fmt(v[col("使用日")]), usedMemo: fmt(v[col("使用メモ")]),
      name: fmt(v[col("お名前")]), tel: fmt(v[col("電話番号")]), visitDate: day(v[col("来店日")]), therapist: fmt(v[col("担当セラピスト")]), course: fmt(v[col("コース")]), scores: {} };
    SURVEY_SCORES.forEach(function (s) { var x = Number(v[col(s[1])]); o.scores[s[0]] = x; if (x) sum[s[0]] = (sum[s[0]] || 0) + x; });
    ["また利用したいか", "次回の希望", "知ったきっかけ", "おすすめ度（0〜10）", "良かった点", "改善してほしい点", "セラピストへのメッセージ"].forEach(function (h, k) {
      o[["again", "next", "from", "nps", "good", "improve", "message"][k]] = fmt(v[col(h)]);
    });
    n++;
    return o;
  }).reverse();
  var avg = {}; SURVEY_SCORES.forEach(function (s) { avg[s[0]] = n ? Math.round((sum[s[0]] || 0) / n * 10) / 10 : 0; });
  return jsonSafe_({ ok: true, rows: rows, avg: avg, count: n, items: SURVEY_SCORES });
}

/* 管理画面：クーポン番号を使用済みにする（期限切れ・使用済みは断る）。memo に予約IDやコースを残せる */
function adminSurveyCouponUse(code, memo) {
  var staff = requireStaff_();
  code = String(code || "").trim().toUpperCase();
  return withLock_(function () {
    var bk = ledgerBook_(), sh = bk.getSheetByName(SURVEY_SHEET);
    if (!sh || sh.getLastRow() < 2) return { ok: false, reason: "クーポンが見つかりません。" };
    var vals = sh.getRange(2, 1, sh.getLastRow() - 1, SURVEY_HEAD.length).getValues();
    for (var i = 0; i < vals.length; i++) {
      if (String(vals[i][SURVEY_COL["クーポン番号"]]).toUpperCase() !== code) continue;
      if (String(vals[i][SURVEY_COL["使用日"]])) return { ok: false, reason: "このクーポンはすでに使用済みです（" + vals[i][SURVEY_COL["使用日"]] + "）。" };
      var until = surveyCellDay_(vals[i][SURVEY_COL["有効期限"]]);
      var today = surveyDayStr_(nowMs_() - 6 * 3600e3);
      if (until && until < today) return { ok: false, reason: "有効期限（" + until + "）を過ぎています。" };
      var now = Utilities.formatDate(new Date(nowMs_()), "Asia/Tokyo", "yyyy/MM/dd HH:mm");
      sh.getRange(i + 2, SURVEY_COL["使用日"] + 1, 1, 2).setValues([[now, safeCell_(String(memo || "").slice(0, 100))]]);
      logHistory_("", staff, "COUPON_USE", { code: code }, { usedAt: now });
      return { ok: true, usedAt: now };
    }
    return { ok: false, reason: "クーポン番号が見つかりません。" };
  });
}

/* ---------- 分析：予約の入口・曜日×時間帯（2026-12-15 オーナーの指示） ----------
   予約台帳の「確定」の予約だけを数える（キャンセル・期限切れ・仮予約は数えない）。お客様の名前・連絡先は使わない。
   きっかけ：WEB予約はお客様がフォームで選んだもの、電話・LINE は管理画面の登録で選んだもの（スタッフメモの「きっかけ:」）。
   時間帯：開始時刻で数える。朝6時より前は前の営業日の 24時〜29時 として数える。 */
var HOW_SOURCES = ["店舗HP", "エステ魂", "駅ちか", "エステラブ", "エステ番長", "メンズエステランキング", "Relaxi（リラクシィ）",
  "02（ゼロツー）", "X（旧Twitter）", "Instagram", "TikTok", "GoogleMap", "シティヘブン", "看板", "知人の紹介", "リピート（2回目以降）", "該当なし"];
function howOf_(memo) {
  var m = String(memo || "").match(/きっかけ:\s*([^/]+?)\s*(?:\/|$)/);
  return m ? m[1].trim() : "";
}
function insightsFrom_(rows, nowMs, weeks) {
  var DAY = 86400000, from = nowMs - weeks * 7 * DAY;
  var list = rows.filter(function (r) { return r.status === STATUS.CONFIRMED && r.startAt >= from && r.startAt <= nowMs; });
  var how = {}, channel = {}, grid = {}, dows = [0, 0, 0, 0, 0, 0, 0], total = 0, minH = 99, maxH = -1;
  list.forEach(function (r) {
    total++;
    var h = howOf_(r.staffMemo) || "未記入";
    var price = Number(r.price) || 0;
    (how[h] = how[h] || { count: 0, sales: 0 }).count++;
    how[h].sales += price;
    var ch = String(r.source || "不明");
    channel[ch] = (channel[ch] || 0) + 1;
    var j = new Date(r.startAt + 9 * 3600000); // JST の壁時計
    var hour = j.getUTCHours(), dow = j.getUTCDay();
    if (hour < 6) { hour += 24; dow = (dow + 6) % 7; } // 朝6時までは前の営業日
    var key = dow + ":" + hour;
    (grid[key] = grid[key] || { count: 0, minutes: 0 }).count++;
    grid[key].minutes += Number(r.durationMin) || 0;
    dows[dow]++;
    if (hour < minH) minH = hour;
    if (hour > maxH) maxH = hour;
  });
  var howList = Object.keys(how).map(function (k) { return { how: k, count: how[k].count, sales: how[k].sales }; })
    .sort(function (a, b) { return b.count - a.count || (a.how < b.how ? -1 : 1); });
  return {
    ok: true, weeks: weeks, from: fmtJst(from).slice(0, 10), to: fmtJst(nowMs).slice(0, 10), total: total,
    how: howList, channel: channel, grid: grid, dows: dows,
    hours: total ? { min: Math.min(minH, 12), max: Math.max(maxH, 25) } : { min: 12, max: 25 },
  };
}
function adminInsights(weeks) {
  requireStaff_();
  var w = Math.max(1, Math.min(26, Math.floor(Number(weeks) || 8)));
  return jsonSafe_(insightsFrom_(readLedger_(), nowMs_(), w));
}

/* ---------- 版の確認（貼り替え漏れ・途中で切れたコピーの検出用） ----------
   管理画面（Admin.html）は開いたときにこの版を確認し、Code.gs / lib.gs が古い・途中までしか
   貼られていない場合に警告を出す。※必ずファイルの「最後」に置く（途中で切れると無くなるので検出できる）。
   コードを変更したら Admin.html の APP_VERSION・lib.gs の LIB_VERSION と一緒に上げる。 */
var CODE_VERSION = "2026-12-15-1";
function adminVersion() {
  return { code: CODE_VERSION, lib: typeof LIB_VERSION === "undefined" ? "" : LIB_VERSION };
}
