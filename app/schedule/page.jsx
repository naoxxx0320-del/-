"use client";

import { useEffect, useState } from "react";
import SiteChrome from "../_components/SiteChrome";
import NavGrid from "../_components/NavGrid";
import Breadcrumbs from "../_components/Breadcrumbs";
import StaffCard from "../_components/StaffCard";
import schedule from "../../data/schedule.json";
import roster from "../../data/roster.json";
import { upcomingDays, dayKey, bizTodayKey } from "../_components/scheduleDays";
import { useNowMs, liveStatus } from "../_components/today";

// 名前 → プロフィール（写真・スペック等は「本日の出勤」シートで一元管理）
const PROFILE = Object.fromEntries(roster.map((p) => [p.name, p]));

export default function Schedule() {
  // 公開時点で過去日は除いてあるが、次の更新までに日付が変わることがあるので、見た時点でも過去日を外す
  const [days, setDays] = useState(schedule.days || []);
  const [active, setActive] = useState(0);
  const [todayKey, setTodayKey] = useState(null);
  useEffect(() => {
    const u = upcomingDays(schedule.days || []);
    if (u.length !== days.length) {
      setDays(u);
      setActive(0);
    }
    const tk = bizTodayKey();
    setTodayKey(tk);
    // ?day=next（トップの「明日以降の出勤情報を見る」）なら、今日より後で最初の出勤日を開く
    try {
      if (new URLSearchParams(window.location.search).get("day") === "next") {
        const i = u.findIndex((d) => (dayKey(d.date) ?? 0) > tk);
        if (i >= 0) setActive(i);
      }
    } catch (e) {}
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const day = days[active] || { list: [] };
  const isToday = todayKey != null && dayKey(day.date) === todayKey;
  const nowMs = useNowMs(); // 今日の行は、出勤時間を過ぎた人を「受付終了」、満了の印の人を「満員」に

  // 出勤情報の各行に、名前一致でプロフィールを合成（出勤時間・ステータスは行の値を使用）
  const cards = day.list.map((e) => {
    const p = PROFILE[e.name] || {};
    return {
      ...p,
      name: e.name,
      sched: e.time || p.sched || "",
      status: liveStatus({ names: [e.name, p.nameFull], time: e.time, status: e.status || p.status || "", dayK: dayKey(day.date), todayK: todayKey, nowMs }),
      schedSub: "",
      absent: undefined,
      // 今日以外の日は「本日出勤」ではなく「出勤予定」
      ribbonOverride: isToday ? null : { label: "出勤予定", cls: "today" },
    };
  });

  return (
    <div className="stage">
      <div
        className="device"
        style={{
          background:
            "#f4efe7 url(../bg-marble.jpg) top center / 100% auto repeat",
        }}
      >
        <Breadcrumbs items={[{ name: "出勤情報", path: "schedule/" }]} jsonld={false} />
        <div className="page-head">
          <div className="ph-en">Schedule</div>
          <h1 className="ph-jp ph-long">セラピスト出勤スケジュール</h1>
        </div>
        {/* 取り込んだ日時（暦の日付）。営業日（朝6時まで前日）の日付と混ぜない */}
        {(schedule.updatedAt || schedule.updated) && (
          <p className="sch-updated">出勤情報の更新：{schedule.updatedAt || schedule.updated}</p>
        )}

        <NavGrid base="../" />

        <div className="sch-tabs">
          {days.map((d, i) => (
            <button
              key={i}
              className={`sch-tab ${i === active ? "on" : ""}`}
              onClick={() => setActive(i)}
            >
              {d.label}
            </button>
          ))}
        </div>

        <div className="area-band">
          <svg className="ab-dia" viewBox="0 0 24 24" width="26" height="26" aria-hidden="true">
            <path d="M4.5 9 L12 2.5 L19.5 9 L12 21.5 Z" fill="none" stroke="#fff" strokeWidth="1.2" strokeLinejoin="round" />
            <path d="M4.5 9 H19.5 M9 9 L12 21.5 M15 9 L12 21.5 M9 9 L12 2.5 M15 9 L12 2.5" fill="none" stroke="#fff" strokeWidth="0.9" />
          </svg>
          <span className="ab-name">{schedule.area || "亀戸"}</span>
        </div>

        {cards.length === 0 ? (
          <p className="therapists-empty">
            {days.length === 0
              ? "現在掲載中の出勤予定はありません。出勤予定が決まり次第、このページでお知らせします。"
              : "この日の出勤情報はまだありません。"}
          </p>
        ) : (
          <section className="staff-grid">
            {cards.map((t, i) => (
              <StaffCard
                t={t}
                base="../"
                href={t.id ? `../therapist/${t.id}/` : "#"}
                sched={t.sched}
                showToday={false}
                status={t.status}
                reserveHref={`../reserve/?t=${encodeURIComponent(t.name)}&d=${encodeURIComponent(
                  day.date || day.label || ""
                )}`}
                key={i}
              />
            ))}
          </section>
        )}

        <SiteChrome base="../" />
      </div>
    </div>
  );
}
