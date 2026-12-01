// 管理画面のまとめ：記録から今日の状況を作る（通信しない）
import test from "node:test";
import assert from "node:assert/strict";
import { summarize, bizDay, scrub, newProblems, todayLines } from "../src/status.mjs";

const NOW = Date.parse("2026-12-01T10:20:00Z"); // 日本時間 19:20

test("営業日は朝6時（日本時間）から", () => {
  assert.equal(bizDay(NOW).date, "2026-12-01");
  assert.equal(new Date(bizDay(NOW).start).toISOString(), "2026-11-30T21:00:00.000Z");
  assert.equal(bizDay(Date.parse("2026-12-01T20:30:00Z")).date, "2026-12-01"); // 翌5:30 はまだ前の営業日
});

test("今日の行だけ・時刻のない続きの行は入れない", () => {
  const t = "2026-11-30T20:59:00.000Z きのう\n2026-12-01T06:00:00.000Z きょう\n    - 続きの行\n";
  assert.deepEqual(todayLines(t, bizDay(NOW).start).map((l) => l.text), ["きょう"]);
});

test("秘密に見えるものは消す", () => {
  assert.equal(scrub("https://x.jp/a?token=abc 止まりました"), "https://x.jp/a 止まりました");
  assert.equal(scrub("連絡 taro@example.com 090-1234-5678"), "連絡 （メール） （電話）");
  assert.equal(scrub("鍵 " + "a".repeat(40)), "鍵 （省略）");
  assert.equal(scrub("本日 20:30〜21:30"), "本日 20:30〜21:30");
});

test("まとめ：要確認・止まった機能・回数", () => {
  const logs = {
    "auto-log.txt": [
      "2026-12-01T09:07:00.000Z ---- 自動実行 ----",
      "2026-12-01T09:08:00.000Z 出勤 ekichika：すべて反映され、読み直して一致を確認しました（1件）",
      "2026-12-01T09:13:00.000Z 要確認：esban に取り消し候補の出勤があります（手で確認してください）／エステ魂のご案内状況で止まりました",
      "2026-12-01T10:07:00.000Z ---- 自動実行 ----",
      "2026-12-01T10:13:00.000Z サイトの組み立て直し：呼び出しました",
      "2026-12-01T10:13:30.000Z 要確認：esban に取り消し候補の出勤があります（手で確認してください）",
    ].join("\n"),
    "estama-gonow-log.txt": "2026-12-01T09:11:00.000Z ご案内状況：止まりました：locator.click: Timeout\nCall log:\n2026-12-01T10:12:00.000Z ご案内状況：残り 21回／かのん=今すぐ … 「◎今すぐご案内可」で表示しました（残り 21 → 20）\n",
    "news-log.txt": "2026-12-01T10:12:38.944Z 駅ちか：投稿し、一覧で確認しました：本日の出勤\n",
  };
  const s = summarize({ logs, nowMs: NOW, browserOk: true });
  assert.equal(s.bizDate, "2026-12-01");
  assert.equal(s.mac.runsToday, 2);
  assert.equal(s.mac.finishedToday, 2);
  assert.deepEqual(s.attention, [{ level: "yellow", text: "エステ番長 に取り消し候補の出勤があります（手で確認してください）" }]);
  const g = s.features.find((f) => f.key === "gonow");
  assert.equal(g.level, "green"); // 最後は表示できている
  assert.equal(g.done, 1);
  assert.equal(g.stopped, 1);
  assert.equal(g.items[0].text.startsWith("ご案内状況：残り 21回"), true);
  assert.equal(s.features.find((f) => f.key === "site").done, 1);
  assert.equal(s.features.find((f) => f.key === "news").done, 1);
  assert.equal(s.features.find((f) => f.key === "soku").level, "grey");
});

test("最後が止まっていれば赤・ブラウザが閉じていれば先頭に", () => {
  const logs = {
    "auto-log.txt": "2026-12-01T10:07:00.000Z ---- 自動実行 ----\n2026-12-01T10:13:00.000Z すべて終わりました\n",
    "boost-log.txt": "2026-12-01T10:13:00.000Z 駅ちか 一括上位表示：止まりました（ボタンが見つかりません）\n",
  };
  const s = summarize({ logs, nowMs: NOW, browserOk: false });
  assert.equal(s.features.find((f) => f.key === "boost").level, "red");
  assert.equal(s.attention[0].level, "red");
  assert.match(s.attention[0].text, /作業用ブラウザ/);
  assert.ok(s.attention.some((a) => /上位表示・アピール/.test(a.text)));
});

test("自動実行の途中なら、その旨を出す", () => {
  const logs = { "auto-log.txt": "2026-12-01T09:13:00.000Z すべて終わりました\n2026-12-01T10:07:00.000Z ---- 自動実行 ----\n" };
  assert.match(summarize({ logs, nowMs: NOW }).attention[0].text, /途中/);
});

test("Mac の通知は、今日まだ知らせていないものだけ", () => {
  const st = {};
  assert.deepEqual(newProblems(["A", "B"], st, "2026-12-01"), ["A", "B"]);
  assert.deepEqual(newProblems(["A", "B"], st, "2026-12-01"), []);
  assert.deepEqual(newProblems(["A", "C"], st, "2026-12-01"), ["C"]);
  assert.deepEqual(newProblems(["A"], st, "2026-12-02"), ["A"]);
});

test("サイトの記号は名前にする（URL の中は変えない）", () => {
  assert.equal(scrub("esban に取り消し候補／出勤 esthe-ranking：すべて反映"), "エステ番長 に取り消し候補／出勤 全国メンズエステランキング：すべて反映");
  assert.equal(scrub("https://rx-sns.jp/u/aromadiamond"), "https://rx-sns.jp/u/aromadiamond");
});
