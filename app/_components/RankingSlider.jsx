"use client";
/* 人気セラピストランキング（トップ）。管理画面の「表示順」が小さい人から5人を、1枚ずつスライドで見せる。
   1〜3位は金・銀・銅の王冠、4位以降は番号。カードには写真・順位・名前と、本日の出勤時間
   （本日出勤がなければ次の出勤日）を出す。指で横にすべらせる／左右のボタン／下の点で切り替え。 */
import { useEffect, useRef, useState } from "react";
import rosterData from "../../data/roster.json";
import schedule from "../../data/schedule.json";
import { byRank } from "./rank";
import { photoSrc } from "./photo";
import { displayName } from "./names";
import { dayKey } from "./scheduleDays";
import { useTodayKey } from "./today";

const MAX = 5;
export const RANKED = byRank(rosterData.filter((t) => Number.isFinite(t.rank))).slice(0, MAX);

const MEDAL = ["gold", "silver", "bronze"];

function Crown({ tone }) {
  return (
    <svg className={`rkg-crown ${tone}`} viewBox="0 0 64 44" aria-hidden="true">
      <path d="M6 14l13 12L32 6l13 20 13-12-5 24H11z" />
      <rect x="11" y="38" width="42" height="5" rx="1.5" />
      <circle cx="6" cy="13" r="3.4" />
      <circle cx="32" cy="5" r="3.6" />
      <circle cx="58" cy="13" r="3.4" />
    </svg>
  );
}

/** 本日の出勤（あれば）。なければ今日より後の一番近い出勤。 */
function shiftOf(name, todayKey) {
  const days = (schedule.days || [])
    .map((d) => ({ k: dayKey(d.date), label: d.label || "", e: (d.list || []).find((x) => x.name === name) }))
    .filter((d) => d.k && d.e && d.k >= todayKey)
    .sort((a, b) => a.k - b.k);
  const d = days[0];
  if (!d) return null;
  const time = String(d.e.time || "").trim();
  return d.k === todayKey ? { today: true, text: time ? `本日 ${time}` : "本日出勤" } : { today: false, text: `次回 ${d.label}${time ? ` ${time}` : ""}` };
}

export default function RankingSlider({ base = "" }) {
  const todayKey = useTodayKey();
  const track = useRef(null);
  const [active, setActive] = useState(0);

  // すべらせた位置から、今見えているカードを決める
  useEffect(() => {
    const el = track.current;
    if (!el) return;
    let raf = 0;
    const onScroll = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => {
        const cards = [...el.children];
        const mid = el.scrollLeft + el.clientWidth / 2;
        let best = 0, bestD = Infinity;
        cards.forEach((c, i) => { const d = Math.abs(c.offsetLeft + c.offsetWidth / 2 - mid); if (d < bestD) { bestD = d; best = i; } });
        setActive(best);
      });
    };
    el.addEventListener("scroll", onScroll, { passive: true });
    return () => { el.removeEventListener("scroll", onScroll); cancelAnimationFrame(raf); };
  }, []);

  const go = (i) => {
    const el = track.current;
    if (!el) return;
    const n = Math.max(0, Math.min(RANKED.length - 1, i));
    const c = el.children[n];
    const reduce = typeof window !== "undefined" && window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    el.scrollTo({ left: c.offsetLeft - (el.clientWidth - c.offsetWidth) / 2, behavior: reduce ? "auto" : "smooth" });
    setActive(n);
  };

  if (!RANKED.length) return null;

  return (
    <section className="rkg" aria-labelledby="rkg-h" aria-roledescription="カルーセル">
      <div className="section-head">
        <div className="sh-en">Ranking</div>
        <h2 className="sh-jp" id="rkg-h">人気セラピストランキング</h2>
      </div>

      <div
        className="rkg-track"
        ref={track}
        tabIndex={0}
        aria-label="ランキングのカード。左右にすべらせて切り替えます"
        onKeyDown={(e) => {
          if (e.key === "ArrowRight") { e.preventDefault(); go(active + 1); }
          if (e.key === "ArrowLeft") { e.preventDefault(); go(active - 1); }
        }}
      >
        {RANKED.map((t, i) => {
          const n = i + 1;
          const tone = MEDAL[i] || "plain";
          const src = photoSrc(t.photo, base);
          const sh = shiftOf(t.name, todayKey);
          return (
            <article
              className={`rkg-card ${tone} ${i === active ? "is-active" : ""}`}
              key={t.id ?? t.name}
              aria-roledescription="スライド"
              aria-label={`${n}位 ${displayName(t)}（全${RANKED.length}人中）`}
            >
              <a className="rkg-link" href={`${base}therapist/${t.id ?? n}/`}>
                <div className="rkg-head">
                  {n <= 3 ? <Crown tone={tone} /> : null}
                  <span className="rkg-no">
                    <span className="rkg-no-en">No.</span>
                    {n}
                  </span>
                </div>
                <div className="rkg-frame">
                  <span className="rkg-corner tl" aria-hidden="true" />
                  <span className="rkg-corner tr" aria-hidden="true" />
                  <span className="rkg-corner bl" aria-hidden="true" />
                  <span className="rkg-corner br" aria-hidden="true" />
                  <div className="rkg-photo" style={{ background: t.photoBg }}>
                    {src ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img src={src} alt={displayName(t)} loading={i === 0 ? "eager" : "lazy"} />
                    ) : (
                      <span className="rkg-ph" aria-hidden="true">◆</span>
                    )}
                  </div>
                </div>
                <div className="rkg-body">
                  <div className="rkg-name">
                    {displayName(t)}
                    {t.isNew ? <span className="rkg-new">NEW</span> : null}
                  </div>
                  {sh ? (
                    <div className={`rkg-shift ${sh.today ? "today" : ""}`}>{sh.text}</div>
                  ) : (
                    <div className="rkg-shift none">出勤予定は近日公開</div>
                  )}
                  <span className="rkg-more">プロフィールを見る</span>
                </div>
              </a>
            </article>
          );
        })}
      </div>

      <div className="rkg-ctrl">
        <button type="button" className="rkg-btn prev" onClick={() => go(active - 1)} disabled={active === 0} aria-label="前の順位へ">
          <span aria-hidden="true">‹</span>
        </button>
        <div className="rkg-dots" role="tablist" aria-label="順位を選ぶ">
          {RANKED.map((t, i) => (
            <button
              type="button"
              key={i}
              role="tab"
              aria-selected={i === active}
              aria-label={`${i + 1}位 ${displayName(t)}`}
              className={`rkg-dot ${i === active ? "on" : ""}`}
              onClick={() => go(i)}
            />
          ))}
        </div>
        <button type="button" className="rkg-btn next" onClick={() => go(active + 1)} disabled={active === RANKED.length - 1} aria-label="次の順位へ">
          <span aria-hidden="true">›</span>
        </button>
      </div>
      <p className="rkg-count" aria-live="polite">
        {active + 1} / {RANKED.length}
      </p>
    </section>
  );
}
