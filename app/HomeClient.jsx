"use client";

import { useState, useEffect, useRef } from "react";
import SiteChrome from "./_components/SiteChrome";
import StaffCard from "./_components/StaffCard";
import NavGrid from "./_components/NavGrid";
import { photoSrc } from "./_components/photo";
import { SITE, telHref } from "./_lib/site";
import guideData from "../data/guide.json";
import rosterData from "../data/roster.json";
import links from "../data/links.json";
import banners from "../data/banners.json";
import { byRank } from "./_components/rank";
import RelaxiTimeline from "./_components/RelaxiTimeline";
import RankingSlider from "./_components/RankingSlider";
import { publicPosts, dateLabel } from "./_lib/news";
import price from "../data/price.json";
import offersData from "../data/offers.json";
import { HAS_TODAY, useTodayKey, useNowMs, liveStatus, keyLabel, todayList, todayCards, SCHEDULE_UPDATED, SCHEDULE_UPDATED_AT, SCHEDULE_AREA } from "./_components/today";

/* ---- data ---------------------------------------------------------- */

// Hero slides — the small thumbnails below switch the big image.
// すべて実バナー（3:2に正規化済み。余白は各バナーの背景色に馴染ませて切れなし）。
const BASE_SLIDES = [
  {
    // 順位は日々変わるため、日付を画像と alt に入れている。順位が変わったら外すこと。
    t: "ランキング\n第1位",
    img: "slide-ranking1.jpg",
    alt: "全国メンズエステランキング 亀戸・小岩エリア 総合エステランキング 第1位獲得（2026年11月23日時点）｜AROMA DIAMOND アロマダイヤモンド 亀戸",
  },
  {
    // ランキングの掲載画面（1位のときのスクリーンショット。紹介文より上だけ）。日付は入れない（オーナーの指示）。順位が変わったら外すこと。
    t: "ランキング\n掲載画面",
    img: "slide-ranking-view.jpg",
    alt: "全国メンズエステランキング 亀戸・小岩エリア 総合エステランキング 第1位の掲載画面（ランキングは毎日更新されます）｜AROMA DIAMOND アロマダイヤモンド 亀戸",
  },
  {
    t: "新規・新人\n特別割引",
    img: "slide-shinki.jpg",
    alt: "新規・新人特別割引 2000円OFF｜AROMA DIAMOND アロマダイヤモンド 亀戸",
  },
  // 「11月限定 オープン記念特典」（slide-kinen.jpg）は終了したため外した（2026-12-03）
  {
    t: "セラピスト\n大募集",
    img: "slide-recruit.jpg",
    alt: "セラピスト大募集 高収入・完全個室待機・安心のサポート体制｜AROMA DIAMOND アロマダイヤモンド 亀戸",
  },
  {
    t: "会員様\n限定特典",
    img: "slide-member.jpg",
    alt: "会員様限定特典 VIP会員様だけの特別なサービス｜AROMA DIAMOND アロマダイヤモンド 亀戸",
  },];

// スマホ表示用の縮小版（public/ の「〜-860.jpg」）。元画像を差し替えたら縮小版も作り直すこと。
const smallOf = (img) => img.replace(/\.jpg$/, "-860.jpg");

// 只今の案内状況・本日の出勤：週間出勤表（schedule.json）の今日の行から作る（管理画面の「本日」で
// 空き状況・案内時刻・並び順を変更）。古いデータ（today 無し）のときは従来の guide.json / 名簿を使う。
const LEGACY_THERAPISTS = rosterData.filter((t) => !t.absent);
// 名前（照合キー）→ 表示名（nameFull）。案内一覧など、出勤行だけで表示名が無い箇所の補完用。
const NAME2FULL = Object.fromEntries(
  rosterData.filter((t) => t.nameFull).map((t) => [t.name, t.nameFull])
);
const NEW_FACE_MAX = 4;
const NEWS = publicPosts().slice(0, 3); // トップに出すお知らせ（最新3件）
// 店舗紹介に出す新規割（割引データと同じ値。終了日が入っていれば出さない）
const SHINKI = (offersData.items || []).find((o) => o.id === "shinki" && !o.until) || null;
// 店舗紹介に出す90分の料金（料金データと同じ値）
const INTRO_PRICE90 = (() => {
  const c = (price.courses || []).find((x) => x.title === "90分コース");
  return c ? c.price.toLocaleString("ja-JP") + "円" : "";
})(); // トップの NEW FACE に並べる最大人数（超えたら「新人をすべて見る」）

// ステータス表示の色分けクラス
const STATUS_CLASS = {
  空きあり: "ok",
  残りわずか: "few",
  満員: "full",
  受付終了: "closed",
};

/* ---- page ---------------------------------------------------------- */

export default function HomeClient({ notice = null }) {
  // お知らせのスライド（休業など。app/page.jsx が日付で決めて渡す）があれば先頭に入れる
  const SLIDES = notice ? [notice, ...BASE_SLIDES] : BASE_SLIDES;
  const todayKey = useTodayKey();
  const nowMs = useNowMs(); // 出勤時間を過ぎた人を「受付終了」にするため（1分ごと）
  const THERAPISTS = HAS_TODAY ? todayCards(todayKey, rosterData, nowMs) : LEGACY_THERAPISTS;
  // NEW FACE（新人情報）：管理画面で「新人」にチェックした人。並びは「表示順」→名簿の順。
  // 「本日出勤」のリボンは週間出勤表の今日の行で判定（出勤していない日は付けない）。
  const todayNames = HAS_TODAY ? new Set(todayList(todayKey).map((e) => e.name)) : null;
  const NEW_FACES = byRank(rosterData.filter((t) => t.isNew)).map((t) =>
    todayNames ? { ...t, absent: !todayNames.has(t.name) } : t
  );
  // 「本日の出勤」カードに出す出勤時間（例「16:00〜翌3:00」。新人情報には出さない）。左上に「本日出勤」リボンがあるので「本日」は付けない。
  const timeOnly = (s) => String(s || "").replace(/^本日\s*/, "");
  const todayRows = HAS_TODAY ? todayList(todayKey) : [];
  const GUIDE = HAS_TODAY
    ? todayRows.length
      ? [{ area: SCHEDULE_AREA, list: todayRows.map((e) => ({ name: e.name, nameFull: NAME2FULL[e.name], time: e.guideTime || "", status: liveStatus({ names: [e.name, NAME2FULL[e.name]], time: e.time, status: e.status || "", dayK: todayKey, todayK: todayKey, nowMs }) })) }]
      : []
    : guideData.areas;
  const GUIDE_DATE = HAS_TODAY ? keyLabel(todayKey) : guideData.date;
  // 更新は「取り込んだ日時」（暦の日付つき 例 11/18 02:48）。深夜は対象日（営業日）と日付が違うため日付も出す
  const GUIDE_UPDATED = HAS_TODAY
    ? SCHEDULE_UPDATED_AT
      ? SCHEDULE_UPDATED_AT.replace(/^\d{4}\//, "")
      : SCHEDULE_UPDATED
    : guideData.updated;
  const [activeSlide, setActiveSlide] = useState(0);
  const slideTimer = useRef(null);

  // オートプレイ（約5秒ごと）。動きを控える設定の端末では自動再生しない。
  useEffect(() => {
    if (typeof window === "undefined") return;
    const reduce =
      window.matchMedia &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (reduce || SLIDES.length <= 1) return;
    slideTimer.current = setInterval(() => {
      setActiveSlide((i) => (i + 1) % SLIDES.length);
    }, 5000);
    return () => clearInterval(slideTimer.current);
  }, []);

  // サムネイル操作時は自動送りのタイマーを一度リセット（直後に切り替わらないように）
  const selectSlide = (i) => {
    setActiveSlide(i);
    if (slideTimer.current) {
      clearInterval(slideTimer.current);
      const reduce =
        window.matchMedia &&
        window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      if (!reduce && SLIDES.length > 1) {
        slideTimer.current = setInterval(() => {
          setActiveSlide((n) => (n + 1) % SLIDES.length);
        }, 5000);
      }
    }
  };

  return (
    <div className="stage">
      <div
        className="device"
        style={{
          background:
            "#f4efe7 url(bg-marble.jpg) top center / 100% auto repeat",
        }}
      >
        {/* ---------- HEADER ---------- */}
        <header className="hero-header">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img className="hero-img" src={photoSrc("hero-banner.jpg")} alt="men's esthetic AROMA DIAMOND アロマダイヤモンド KAMEIDO / 亀戸" />
        </header>

        {/* ---------- 営業時間・電話受付バー ---------- */}
        <div className="hours-bar">
          <span className="hb-item">
            <svg
              className="hb-ico"
              viewBox="0 0 24 24"
              width="15"
              height="15"
              aria-hidden="true"
            >
              <circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" strokeWidth="1.6" />
              <path d="M12 7v5.2l3.4 2" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
            <span className="hb-label">営業時間</span>
            <span className="hb-time">{SITE.hoursBusiness}</span>
          </span>
          <span className="hb-sep" aria-hidden="true" />
          <span className="hb-item">
            <svg
              className="hb-ico"
              viewBox="0 0 24 24"
              width="15"
              height="15"
              aria-hidden="true"
            >
              <path
                d="M6.5 3.5c.6 0 1.1.4 1.3 1l.8 2.7c.2.6 0 1.2-.5 1.6l-1.2.9c1 2.1 2.7 3.8 4.8 4.8l.9-1.2c.4-.5 1-.7 1.6-.5l2.7.8c.6.2 1 .7 1 1.3v2.6c0 .8-.7 1.5-1.5 1.4C11.1 20.6 3.4 12.9 3.1 5.4 3 4.6 3.7 4 4.5 4z"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.5"
                strokeLinejoin="round"
              />
            </svg>
            <span className="hb-label">電話受付</span>
            <span className="hb-time">{SITE.hoursPhone}</span>
          </span>
        </div>

        {/* ---------- NAV GRID ---------- */}
        <NavGrid base="" />

        {/* ---------- HERO MAIN (switchable) ---------- */}
        <section className="hero-main">
          {SLIDES.map((s, i) =>
            s.img ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                key={i}
                className={`hm-slide ${i === activeSlide ? "on" : ""}`}
                src={photoSrc(s.img)}
                srcSet={`${photoSrc(smallOf(s.img))} 860w, ${photoSrc(s.img)} 1500w`}
                sizes="(max-width: 430px) 100vw, 430px"
                alt={s.alt || s.t.replace("\n", " ")}
                loading={i === 0 ? "eager" : "lazy"}
                width="1500"
                height="1000"
              />
            ) : (
              <div
                key={i}
                className={`hm-slide hm-ph ${i === activeSlide ? "on" : ""}`}
                style={{ background: s.bg }}
              >
                <div className="hm-ph-txt">
                  {s.t.split("\n").map((line, j) => (
                    <div key={j}>{line}</div>
                  ))}
                </div>
              </div>
            )
          )}
        </section>

        {/* ---------- THUMBNAILS (click to switch main image) ---------- */}
        <div className="campaign">
          {SLIDES.map((s, i) => (
            <button
              type="button"
              key={i}
              className={`camp ${i === activeSlide ? "active" : ""}`}
              onClick={() => selectSlide(i)}
              aria-label={s.t.replace("\n", " ")}
              aria-pressed={i === activeSlide}
              style={
                s.img
                  ? {
                      backgroundImage: `url(${photoSrc(smallOf(s.img))})`,
                      backgroundSize: "cover",
                      backgroundPosition: "center",
                    }
                  : { background: s.bg }
              }
            >
              {!s.img &&
                s.t.split("\n").map((line, j) => <div key={j}>{line}</div>)}
            </button>
          ))}
        </div>

        {/* ---------- 店舗紹介（ページの主見出し＋特徴＋主要ページへの導線） ---------- */}
        <section className="home-intro" aria-labelledby="home-h1">
          <h1 className="home-intro-h1" id="home-h1">
            <span className="hi-sub">亀戸のメンズエステ</span>
            <span className="hi-main">AROMA DIAMOND</span>
            <span className="hi-ja">（アロマダイヤモンド）</span>
          </h1>
          {/* 店舗紹介：検索した人が知りたい事実（場所・個室・営業時間・料金・割引・錦糸町から）を最初に短く。
              数字は共通の設定・料金データから表示する */}
          <p className="home-intro-p">
            AROMA DIAMOND（アロマダイヤモンド）は、{SITE.station}{SITE.stationExit}から徒歩{SITE.walkMinutes}分のメンズエステです。
            1室だけの完全個室で、アロマオイルを使ったトリートメントをご案内しています。
            営業時間は{SITE.hoursBusiness}。錦糸町駅からも徒歩約15分（JR総武線で1駅）です。
          </p>
          <p className="home-intro-p">
            料金は90分コース{INTRO_PRICE90}（税込）など。
            {SHINKI && <>初めての方は新規割で{SHINKI.amount.toLocaleString("ja-JP")}円OFFになります。</>}
            出勤情報をご確認のうえ、WEB・LINE・お電話からご予約ください。
          </p>
          <p className="home-intro-open">{SITE.openLabel ? `${SITE.openLabel}予定` : SITE.grandOpenLabel}</p>
          <nav className="home-intro-links" aria-label="主要ページ">
            <a href="system/">料金・コース</a>
            <a href="therapist/">セラピスト紹介</a>
            <a href="schedule/">出勤情報</a>
            <a href="access/">アクセス</a>
            <a href="room/">ルーム紹介</a>
            <a href="offers/">割引・キャンペーン</a>
            <a href="faq/">よくある質問</a>
            <a href="reserve/">WEB予約</a>
          </nav>
        </section>

        {/* ---------- 会員制度（DIAMOND MEMBERSHIP）への導線 ---------- */}
        <a className="mb-topbanner" href="membership/">
          <svg viewBox="0 0 24 24" width="30" height="30" aria-hidden="true">
            <path d="M4 9 L8 4 H16 L20 9 L12 20.5 Z M4 9 H20 M8 4 L10 9 L12 20.5 M16 4 L14 9 L12 20.5 M10 9 L12 4 L14 9" fill="none" stroke="#d9bf86" strokeWidth="1.1" strokeLinejoin="round" />
          </svg>
          <span className="mb-topbanner-txt">
            <span className="mb-topbanner-en">DIAMOND MEMBERSHIP</span>
            <span className="mb-topbanner-t">OPENING VIP 先着100名様限定</span>
            <span className="mb-topbanner-s">入会金・年会費無料｜来店するほど、特別な待遇へ</span>
          </span>
          <span className="mb-topbanner-go" aria-hidden="true">›</span>
        </a>

        {/* ---------- INFORMATION / 案内状況 ---------- */}
        <div className="info-head">
          <span className="ih-en">Information</span>
          <span className="ih-jp">最新ご案内情報</span>
        </div>
        <section className="frame">
          <div className="corner tl" />
          <div className="corner tr" />
          <div className="corner bl" />
          <div className="corner br" />
          <div className="guide-date">{GUIDE_DATE}</div>
          <h2 className="guide-title">
            只今の案内状況<small>（更新 {GUIDE_UPDATED}）</small>
          </h2>
          <div className="guide-scroll">
            {GUIDE.length === 0 && <p className="therapists-empty">本日の案内状況は準備中です。</p>}
            {GUIDE.map((g, i) => (
              <div className="guide-block" key={i}>
                <div className="guide-area">{g.area}</div>
                <ul className="guide-list">
                  {g.list.map((t, j) => (
                    <li key={j}>
                      <svg className="gheart" viewBox="0 0 24 20" aria-hidden="true">
                        {/* 店名のダイヤを細い金の線で（上面・カット面の線入り） */}
                        <path d="M6 1h12l5 6-11 12L1 7z" />
                        <path d="M1 7h22M9 1 7 7l5 12 5-12-2-6M7 7l5-6 5 6" />
                      </svg>
                      <span className="gname">{t.nameFull || t.name}</span>
                      {t.time && <span className="gtime">{t.time}〜</span>}
                      {t.status && (
                        <span
                          className={`gstatus ${STATUS_CLASS[t.status] || ""}`}
                        >
                          {t.status}
                        </span>
                      )}
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
        </section>

        {/* ---------- 人気セラピストランキング（管理画面の「表示順」の上位5人。1枚ずつスライド） ---------- */}
        <RankingSlider base="" />

        {/* ---------- NEW FACE（新人情報）：アイボリーの帯・「―― 新人情報 ――」 ---------- */}
        <div className="staff-band">
        <div className="section-head lined">
          <h2 className="sh-jp">新人情報</h2>
        </div>
        {NEW_FACES.length > 0 ? (
          <>
            <section className="staff-grid">
              {NEW_FACES.slice(0, NEW_FACE_MAX).map((t, i) => (
                <StaffCard
                  t={t}
                  href={`therapist/${t.id ?? i + 1}/`}
                  base=""
                  hideNew
                  key={t.id ?? i}
                />
              ))}
            </section>
            {NEW_FACES.length > NEW_FACE_MAX && (
              <a className="more" href="therapist/?tab=new">
                ＞ 新人をすべて見る ＜
              </a>
            )}
          </>
        ) : (
          <p className="therapists-empty">新人セラピストは、決まり次第こちらでご紹介します。</p>
        )}
        </div>

        {/* ---------- SECTION HEAD + AREA BAND（本日の出勤：アイボリーの帯・「―― 本日の出勤 ――」） ---------- */}
        <div className="staff-band">
        <div className="section-head lined">
          <h2 className="sh-jp">本日の出勤</h2>
        </div>
        <div className="area-band">
          <svg className="ab-dia" viewBox="0 0 24 24" width="26" height="26" aria-hidden="true">
            <path d="M4.5 9 L12 2.5 L19.5 9 L12 21.5 Z" fill="none" stroke="#fff" strokeWidth="1.2" strokeLinejoin="round" />
            <path d="M4.5 9 H19.5 M9 9 L12 21.5 M15 9 L12 21.5 M9 9 L12 2.5 M15 9 L12 2.5" fill="none" stroke="#fff" strokeWidth="0.9" />
          </svg>
          <span className="ab-name">亀戸</span>
        </div>

        {/* ---------- THERAPIST GRID ---------- */}
        {THERAPISTS.length > 0 ? (
          <>
            <section className="staff-grid">
              {THERAPISTS.map((t, i) => (
                <StaffCard
                  t={t}
                  href={`therapist/${t.id ?? i + 1}/`}
                  base=""
                  sched={timeOnly(t.sched)}
                  status={t.status}
                  key={i}
                />
              ))}
            </section>
          </>
        ) : (
          <p className="therapists-empty">
            本日の出勤情報は準備中です。しばらくお待ちください。
          </p>
        )}
        {/* 明日以降の出勤：出勤情報ページを「明日（次の出勤日）」のタブで開く。今日0人の日も表示 */}
        <a className="more" href="schedule/?day=next">
          ＞ 明日以降の出勤情報を見る ＜
        </a>
        </div>

        {/* ---------- CONCEPT ---------- */}
        <div className="section-head">
          <div className="sh-en">Concept</div>
          <h2 className="sh-jp">コンセプト</h2>
        </div>
        <section className="concept">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img className="concept-img" src={photoSrc("concept.jpg")} alt="AROMA DIAMOND 亀戸のコンセプトイメージ" width="1452" height="736" loading="lazy" decoding="async" />
          <p className="img-note">※写真はイメージです</p>
          <h3 className="concept-h">
            極上の癒やしと
            <br />
            刺激の空間
          </h3>
          <p className="concept-p">
            当店は亀戸エリアに展開する、日々のストレスや疲れを感じている大人のために創られた、高級メンズエステサロンです。
            「とにかく綺麗な日本人セラピストに癒やされたい」「たまには女性に甘えてみたい」——
            そんな願いに寄り添い、上質な空間と確かな技術で、日常を忘れる極上のひとときをお届けいたします。
          </p>
        </section>

        {/* ---------- THERAPIST ---------- */}
        <div className="section-head">
          <div className="sh-en">Therapist</div>
          <h2 className="sh-jp">セラピスト</h2>
        </div>
        <section className="concept">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img className="concept-img" src={photoSrc("therapist-intro.jpg")} alt="AROMA DIAMOND のセラピスト紹介イメージ" width="1024" height="576" loading="lazy" decoding="async" />
          <p className="img-note">※写真はイメージです</p>
          <h3 className="concept-h">容姿端麗で確かな技術</h3>
          <p className="concept-p">
            当店には、モデルやアイドルを思わせる華やかな女性から、清楚で可憐な学生、
            知的で色香ただようお姉様系まで、幅広いタイプのセラピストが在籍しています。
            きっと、あなた好みのひとりが見つかるはずです。
            デビュー前には技術・接客の研修を丁寧に重ね、確かな技術と心づかいで、
            お客様を極上のひとときへとお連れいたします。
          </p>
        </section>

        {/* ---------- ENVIRONMENT ---------- */}
        <div className="section-head">
          <div className="sh-en">Environment</div>
          <h2 className="sh-jp">癒やしの環境</h2>
        </div>
        <section className="concept">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img className="concept-img" src={photoSrc("room-lounge.jpg")} alt="ソファでくつろげるAROMA DIAMOND 亀戸のルーム（実際の写真）" width="880" height="660" loading="lazy" decoding="async" />
          <h3 className="concept-h">
            完全個室の
            <br />
            ラグジュアリー空間
          </h3>
          <p className="concept-p">
            すべて完全個室のプライベートな空間で、周りを気にせず心からくつろいでいただけます。
            {SITE.station}{SITE.stationExit}から徒歩{SITE.walkMinutes}分。プライバシー保護のため、詳しい場所はご予約確定後にご案内します。
            自分だけの隠れ家として、心と身体を解きほぐす特別な時間をお過ごしください。
          </p>
        </section>
        <a className="more" href="room/">
          ＞ ルーム紹介を見る ＜
        </a>

        {/* ---------- お知らせ（最新3件。管理画面の「お知らせ」から投稿） ---------- */}
        {NEWS.length > 0 && (
          <>
            <div className="section-head">
              <div className="sh-en">News</div>
              <h2 className="sh-jp">お知らせ</h2>
            </div>
            <ul className="nw-list home-news">
              {NEWS.map((p) => (
                <li key={p.id}>
                  <a className="nw-item" href={`news/${encodeURIComponent(p.id)}/`}>
                    <span className="nw-txt">
                      <time className="nw-date" dateTime={p.date}>{dateLabel(p.date)}</time>
                      <span className="nw-title">{p.title}</span>
                    </span>
                  </a>
                </li>
              ))}
            </ul>
            <a className="more" href="news/">
              ＞ お知らせをすべて見る ＜
            </a>
          </>
        )}

        {/* ---------- RESERVATION ---------- */}
        <div className="section-head">
          <div className="sh-en">Reservation</div>
          <h2 className="sh-jp">ご予約</h2>
        </div>
        <section className="reserve">
          <p className="concept-p reserve-lead">
            ご希望の日時・コース・セラピストをお申し付けください。
            ご予約は、お電話・WEB予約・公式LINEにて承っております。
            ご予約の可否、ご予約可能な場合はご案内サロンとご利用料金をお伝えいたします。
          </p>
          <a className="rz-tel" href={telHref()}>
            <span className="rz-ic" aria-hidden="true">
              <svg viewBox="0 0 24 24" width="40" height="40" fill="#edd39b">
                <path d="M6.6 10.9c1.4 2.8 3.7 5.1 6.5 6.5l2.2-2.2c.3-.3.7-.4 1-.2 1.1.4 2.3.6 3.5.6.6 0 1 .5 1 1v3.5c0 .6-.4 1-1 1C10.4 21.6 2.4 13.6 2.4 3.6c0-.6.4-1 1-1h3.5c.6 0 1 .4 1 1 0 1.2.2 2.4.6 3.5.1.3 0 .7-.2 1l-2.7 2.7z" />
              </svg>
            </span>
            <span className="rz-tel-txt">
              <b>お電話予約</b>
              <span className="num">{SITE.telephoneDisplay}</span>
            </span>
          </a>
          <div className="rz-row">
            <a className="rz-btn" href="reserve/">
              <span className="rz-ic" aria-hidden="true">
                <svg viewBox="0 0 32 32" width="26" height="26" fill="none" stroke="#edd39b" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round">
                  <rect x="3.5" y="6" width="25" height="16" rx="2" />
                  <path d="M12 26 H20 M16 22 V26" />
                </svg>
              </span>
              <span>WEB予約</span>
            </a>
            <a className="rz-btn" href={links.line} target="_blank" rel="noopener noreferrer">
              <span className="rz-ic" aria-hidden="true">
                <svg viewBox="0 0 32 32" width="28" height="28">
                  <rect x="2" y="3" width="28" height="26" rx="8" fill="#06c755" />
                  <path d="M16 8.4c-4.7 0-8.5 3-8.5 6.6 0 3.2 3 5.9 7 6.5.27.06.64.18.73.42.08.2.05.52.03.73l-.11.68c-.03.2-.16.8.72.44.88-.36 4.76-2.8 6.5-4.8C22.6 24.6 24.5 22 24.5 15c0-3.6-3.8-6.6-8.5-6.6z" fill="#fff" />
                </svg>
              </span>
              <span>LINE予約</span>
            </a>
          </div>
        </section>

        {/* ---------- Relaxi タイムライン ---------- */}
        <RelaxiTimeline />

        {/* ---------- リンクバナー（求人・提携サイト） ---------- */}
        <section className="home-links">
          {banners.items
            .filter((b) => b.top)
            .map((b) => (
              <a href={b.href} target="_blank" rel={b.rel || "noopener noreferrer"} title={b.title} key={b.href}>
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={b.src} alt={b.alt} width={b.w} height={b.h} loading="lazy" />
                <span className="home-links-label">{b.label}</span>
              </a>
            ))}
        </section>

        {/* ---------- SHARED CHROME (footer + drawer + hamburger) ---------- */}
        <SiteChrome base="" />
      </div>
    </div>
  );
}
