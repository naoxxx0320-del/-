/* 従業員紹介カード（トップ「新人情報」「本日の出勤」／セラピスト一覧／出勤情報で共用）。
   2026-12-04 オーナーの選択「案B：ポートレート」：写真をカードいっぱいに使い、下側を暗くして
   名前（明朝・白）→ 金の短い線 → 「27歳　156cm　E」→ 出勤の表示を写真に重ねる。細い金の内枠。
   出勤の表示：sched があれば「● 本日 19:30〜翌1:00」のえんじの丸ラベル（showToday=false のときは時間だけ）＋空き状況、
   なければ本日出勤の人は「● 本日出勤」、それ以外は「出勤予定を見る ›」（プロフィールの出勤情報へ）。
   右上に白い丸のハート（お気に入り）、左上に新人の「NEW FACE」。
   hideNew：新人情報の欄では見出しで新人と分かるため、NEW FACE を出さない（2026-12-02 オーナーの指示）。
   予約ボタン（出勤情報ページ）は写真の下に帯で出す。 */
import { photoSrc } from "./photo";
import FavoriteHeart from "./FavoriteHeart";
import { displayName } from "./names";

// 以前の斜めリボン用（ほかの画面から使われている場合のために残す）
export function ribbonOf(t) {
  const tags = t.tags || [];
  if (t.ribbonOverride) return t.ribbonOverride;
  if (!t.absent) return { label: "本日出勤", cls: "today" };
  if (tags.includes("人気")) return { label: "人気", cls: "pop" };
  if (tags.includes("おすすめ")) return { label: "おすすめ", cls: "rec" };
  return null;
}

// 空き状況 → 色分けクラス（空きあり=緑 / 残りわずか=橙 / 満員=灰）
function statusClass(status) {
  const s = String(status || "");
  if (s.includes("満") || s.includes("終了")) return "full";
  if (s.includes("わずか") || s.includes("残")) return "few";
  return "ok";
}

/** 「27歳 / 156cm / E」：登録されている項目だけ */
export function profileLine(t) {
  const num = (v) => String(v ?? "").replace(/[^\d.]/g, "");
  const parts = [];
  if (num(t.age)) parts.push(`${num(t.age)}歳`);
  if (num(t.height)) parts.push(`${num(t.height)}cm`);
  // カップは cup の登録値。なければ stats の「B.(E)」から
  const fromStats = ((t.stats || []).find((x) => /^B\./.test(String(x))) || "").match(/\(([A-Za-z]{1,2})\)/);
  const cup = String(t.cup ?? (fromStats ? fromStats[1] : "")).trim().replace(/[()（）]/g, "");
  if (/^[A-Za-z]{1,2}$/.test(cup)) parts.push(cup.toUpperCase());
  return parts.join(" / ");
}

export default function StaffCard({ t, href, base = "", sched, status, reserveHref, hideNew = false, showToday = true }) {
  const src = photoSrc(t.photo, base);
  const scls = statusClass(status);
  const isFull = scls === "full";
  const prof = profileLine(t);
  const name = displayName(t);

  return (
    <article className="staff-card">
      <div className="staff-visual" style={{ background: t.photoBg }}>
        {src ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img className="staff-photo-img" src={src} alt={name} loading="lazy" />
        ) : (
          <span className="staff-ph-dia" aria-hidden="true">◆</span>
        )}
        <span className="staff-shade" aria-hidden="true" />
        {/* カード全体を覆うリンク（ハート・出勤予定リンクと入れ子にならないストレッチリンク方式） */}
        <a className="staff-hit" href={href} aria-label={`${name} のプロフィール`} />
        {t.isNew && !hideNew && <span className="staff-new">NEW FACE</span>}
        <FavoriteHeart id={t.id} name={name} />

        <div className="staff-info">
          <div className="staff-name">{name}</div>
          <span className="staff-rule" aria-hidden="true" />
          {prof && <div className="staff-prof">{prof.split(" / ").join("\u3000")}</div>}

          <div className="staff-when">
            {sched ? (
              <>
                <span className="staff-when-today">
                  <span className="staff-dot" aria-hidden="true" />
                  {showToday ? `本日 ${sched}` : sched}
                </span>
                {status && (
                  <span className={`staff-status ${scls}`}>
                    <span className="staff-status-dot" aria-hidden="true" />
                    {status}
                  </span>
                )}
              </>
            ) : !t.absent ? (
              <span className="staff-when-today">
                <span className="staff-dot" aria-hidden="true" />
                本日出勤
              </span>
            ) : (
              <a className="staff-when-link" href={`${href}#schedule`}>
                出勤予定を見る <span aria-hidden="true">›</span>
              </a>
            )}
          </div>
        </div>
      </div>

      {reserveHref &&
        (isFull ? (
          <div className="staff-reserve disabled" aria-disabled="true">
            {String(status).includes("終了") ? "受付終了" : "満員（予約不可）"}
          </div>
        ) : (
          <a className="staff-reserve" href={reserveHref}>
            この時間で予約する ›
          </a>
        ))}
    </article>
  );
}
