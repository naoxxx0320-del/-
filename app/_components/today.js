"use client";
/* 本日の出勤（週間出勤表＝schedule.json の今日の行）。閲覧時点の営業日（朝6時までは前日）で選ぶ。
   初回の描画は公開時点の today を使い（静的HTMLと一致させる）、表示後に端末の時刻で選び直す。 */
import { useEffect, useState } from "react";
import schedule from "../../data/schedule.json";
import fullToday from "../../data/full-today.json";
import { dayKey, bizTodayKey } from "./scheduleDays";

/* ---- 表示中の空き状況を「今」に合わせる（2026-12-02 オーナーの依頼） ----
   ・出勤時間を過ぎた人は「受付終了」（端末の時刻で判定。1分ごとに見直す）
   ・Mac で「満了」の印を付けた人は、その営業日は「満員」（印はサイトの組み立て直しのときに data/full-today.json に入る） */
export function useNowMs(intervalMs = 60000) {
  const [n, setN] = useState(null); // 初回の描画（静的HTML）は時刻を使わない
  useEffect(() => {
    setN(Date.now());
    const id = setInterval(() => setN(Date.now()), intervalMs);
    return () => clearInterval(id);
  }, [intervalMs]);
  return n;
}
/** 出勤時間「12:00〜18:30」「19:30〜翌1:00」の終わり（営業日の0時からの分）。読めなければ null */
export function shiftEndMin(time) {
  const m = String(time || "").match(/[〜~～\-]\s*(翌)?\s*(\d{1,2}):(\d{2})/);
  if (!m) return null;
  let h = +m[2];
  if (m[1] || h < 6) h += 24;
  return h * 60 + +m[3];
}
/** 日本時間の営業日の0時からの分（朝6時より前は前日の続きとして24時以降） */
export function bizNowMin(nowMs) {
  const j = new Date(nowMs + 9 * 3600e3);
  const h = j.getUTCHours();
  return (h < 6 ? h + 24 : h) * 60 + j.getUTCMinutes();
}
/** その日の表示用の空き状況。今日以外・時刻が分からないときは元のまま */
export function liveStatus({ names, time, status, dayK, todayK, nowMs, full = fullToday }) {
  if (!dayK || dayK !== todayK) return status;
  if (nowMs != null) {
    const end = shiftEndMin(time);
    if (end != null && bizNowMin(nowMs) >= end) return "受付終了";
  }
  const list = (full && dayKey(full.date) === todayK && Array.isArray(full.names)) ? full.names : [];
  if ((names || []).some((n) => n && list.includes(n))) return "満員";
  return status;
}

export const HAS_TODAY = !!schedule.today; // 古いデータ（today 無し）なら従来の名簿の「出勤」列を使う

export function useTodayKey() {
  const [k, setK] = useState(dayKey(schedule.today));
  useEffect(() => {
    setK(bizTodayKey());
  }, []);
  return k;
}

export function keyLabel(k) {
  return k ? `${Math.floor(k / 10000)}/${Math.floor((k % 10000) / 100)}/${k % 100}` : "";
}

// 今日の出勤の行（並び順済み）。無ければ []。
export function todayList(k) {
  const d = (schedule.days || []).find((x) => dayKey(x.date) === k);
  return d ? d.list : [];
}

// 今日の行に名簿のプロフィール（写真など）を合わせたカード用データ（nowMs があれば空き状況を今に合わせる）
export function todayCards(k, roster, nowMs = null) {
  const byName = new Map(roster.map((p) => [p.name, p]));
  return todayList(k).map((e) => {
    const p = byName.get(e.name) || { name: e.name };
    return {
      ...p,
      name: e.name,
      absent: false,
      sched: e.time ? `本日 ${e.time}` : p.sched || "",
      status: liveStatus({ names: [e.name, p.nameFull], time: e.time, status: e.status || p.status || "", dayK: k, todayK: k, nowMs }),
      guideTime: e.guideTime || "",
    };
  });
}

export const SCHEDULE_UPDATED = schedule.updated || "";
// 出勤情報を取り込んだ日時（暦の日付＋時刻 例 "2026/11/18 02:48"）。古いデータでは空。
export const SCHEDULE_UPDATED_AT = schedule.updatedAt || "";
export const SCHEDULE_AREA = schedule.area || "亀戸";
