// 一時休業中のお知らせ（data/closure.json の closed が true のとき、どのページでもこれだけを表示する）。
// 2026-12-17 オーナーの指示：休業中はサイトを封鎖し、休業のお知らせ・お詫び・再開の予定・電話・LINE を出す（文面は closure.json）。
import closure from "../../data/closure.json";
import links from "../../data/links.json";
import { SITE, telHref } from "../_lib/site";

export default function ClosedNotice() {
  return (
    <main className="closed-wrap">
      <div className="closed-card" role="main">
        <p className="closed-brand">AROMA DIAMOND</p>
        <p className="closed-area">アロマダイヤモンド｜{SITE.area}</p>
        <h1 className="closed-title">
          {String(closure.title).split(/(?<=に伴う)/).map((t) => (
            <span className="closed-title-l" key={t}>{t}</span>
          ))}
        </h1>
        <div className="closed-line" aria-hidden="true" />
        <p className="closed-lead">{closure.lead}</p>
        {(closure.body || []).map((t) => (
          <p className="closed-text" key={t}>{t}</p>
        ))}
        {closure.reopen && <p className="closed-reopen">{closure.reopen}</p>}
        {(closure.showTel || closure.showLine) && (
          <div className="closed-contact">
            <p className="closed-contact-h">お問い合わせ</p>
            {closure.showTel && (
              <a className="closed-btn closed-tel" href={telHref()}>
                お電話 {SITE.telephoneDisplay}
              </a>
            )}
            {closure.showLine && links.line && (
              <a className="closed-btn closed-lineb" href={links.line} target="_blank" rel="noopener noreferrer">
                LINEで友だち追加
                <small className="closed-btn-sub">再開のお知らせが届きます</small>
              </a>
            )}
          </div>
        )}
        {closure.closing && <p className="closed-closing">{closure.closing}</p>}
        <p className="closed-sign">{SITE.name}　スタッフ一同</p>
      </div>
    </main>
  );
}
