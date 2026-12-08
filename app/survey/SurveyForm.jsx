"use client";
/* お客様アンケート（/survey/）。
   送信先：予約管理API（data/reserve-config.json の apiV2）の action=survey。
   サーバーが ok とクーポン番号を返したときだけ、お礼とクーポンを表示する（未接続・失敗を成功に見せない）。
   ・記入内容は解析（GA4）に送らない。電話番号はクーポンの確認だけに使う（予約管理の中だけで扱う）。 */
import { useMemo, useState } from "react";
import cfg from "../../data/reserve-config.json";
import { SITE } from "../_lib/site";
import { track } from "../_lib/track";

const API = (cfg.apiV2 || "").trim();
// 評価の項目（サーバーの SURVEY_SCORES と同じ順・同じキー）
const SCORES = [
  ["overall", "総合満足度"],
  ["skill", "施術（技術・力加減）"],
  ["manner", "接客・会話"],
  ["room", "ルームの清潔感・雰囲気"],
  ["reception", "受付・ご案内（予約〜ご来店まで）"],
  ["price", "料金の満足感"],
];
const AGAIN = ["ぜひまた利用したい", "機会があれば利用したい", "わからない", "利用しないと思う"];
const NEXT = ["同じセラピストを指名したい", "ほかのセラピストも試したい", "まだ決めていない"];
const FROM = ["エステ魂", "駅ちか", "エステ番長", "エステラブ", "メンズエステランキング", "リラクシィ", "公式サイト", "X（旧Twitter）", "知人の紹介", "その他"];

function todayBiz() {
  return new Date(Date.now() + 3 * 3600e3).toISOString().slice(0, 10); // 朝6時までは前日（営業日）
}

function Stars({ value, onChange, label }) {
  return (
    <div className="sv-stars" role="radiogroup" aria-label={label}>
      {[1, 2, 3, 4, 5].map((n) => (
        <button
          type="button"
          key={n}
          role="radio"
          aria-checked={value === n}
          aria-label={`${n}`}
          className={`sv-star ${value >= n ? "on" : ""}`}
          onClick={() => onChange(n)}
        >
          ★
        </button>
      ))}
      <span className="sv-star-n">{value ? `${value} / 5` : "未選択"}</span>
    </div>
  );
}

export default function SurveyForm({ therapists, courses }) {
  const today = useMemo(todayBiz, []);
  const [f, setF] = useState({
    name: "", tel: "", visitDate: today, therapist: "", course: "",
    scores: Object.fromEntries(SCORES.map(([k]) => [k, 0])),
    again: "", next: "", from: [], nps: "", good: "", improve: "", message: "", agree: false, website: "",
  });
  const [st, setSt] = useState({ sending: false, done: null, error: "" });
  const set = (k) => (e) => setF((x) => ({ ...x, [k]: e.target.value }));
  const toggleFrom = (v) => setF((x) => ({ ...x, from: x.from.includes(v) ? x.from.filter((y) => y !== v) : [...x.from, v] }));

  const submit = async (e) => {
    e.preventDefault();
    if (st.sending) return;
    const miss = !f.visitDate ? "ご来店日を選んでください。"
      : !f.therapist ? "担当セラピストを選んでください。"
      : SCORES.find(([k]) => !f.scores[k]) ? `${SCORES.find(([k]) => !f.scores[k])[1]}の評価を選んでください。`
      : !f.again ? "また利用したいかを選んでください。"
      : f.tel.replace(/[^\d]/g, "").length < 10 ? "電話番号を入力してください（クーポンの確認に使います）。"
      : !f.agree ? "個人情報の取り扱いに同意してください。" : "";
    if (miss) return setSt({ sending: false, done: null, error: miss });
    if (!API) return setSt({ sending: false, done: null, error: `送信の設定が完了していません。恐れ入りますが、お電話（${SITE.telephoneDisplay}）でお知らせください。` });
    setSt({ sending: true, done: null, error: "" });
    try {
      const res = await fetch(API, { method: "POST", body: JSON.stringify({ action: "survey", ...f }) });
      const r = await res.json();
      if (r && r.ok && r.code) {
        track("survey_submit"); // 件数だけ。記入内容は送らない
        setSt({ sending: false, done: r, error: "" });
        window.scrollTo({ top: 0, behavior: "smooth" });
      } else {
        setSt({ sending: false, done: null, error: (r && r.reason) || "送信できませんでした。時間をおいてもう一度お試しください。" });
      }
    } catch (_) {
      setSt({ sending: false, done: null, error: "通信エラーで送信できませんでした。電波の良い場所でもう一度お試しください。" });
    }
  };

  if (st.done) {
    const r = st.done;
    const until = String(r.until || "").replace(/-/g, "/");
    return (
      <div className="fb-card sv-done" role="status">
        <p className="fb-done-h">ご回答いただき、ありがとうございました。</p>
        <p className="fb-lead">お礼に、次回のご来店で使えるクーポンをお渡しします。<br />この画面を<strong>スクリーンショットで保存</strong>してください。</p>
        <div className="sv-coupon">
          <div className="sv-coupon-h">NEXT VISIT COUPON</div>
          <div className="sv-coupon-amt">{Number(r.amount || 2000).toLocaleString()}<small>円OFF</small></div>
          <div className="sv-coupon-code">{r.code}</div>
          <div className="sv-coupon-until">有効期限：{until} まで</div>
        </div>
        <ul className="sv-rules">
          <li>次回のご来店で、{r.minCourseMin || 90}分以上のコースにご利用いただけます</li>
          <li>ご予約時に「アンケートのクーポン」とクーポン番号をお伝えください</li>
          <li>他の割引との併用はできません。1回限り有効です</li>
          <li>指名料・オプション・延長は対象外です</li>
        </ul>
        {r.duplicate && <p className="fb-lead">※このご来店分のクーポンは発行済みのため、同じ番号を表示しています。</p>}
        <a className="fb-back" href="../">トップへ</a>
      </div>
    );
  }

  return (
    <form className="fb-card" onSubmit={submit} noValidate>
      <p className="fb-lead">
        本日はご来店いただき、ありがとうございました。
        <br />
        今後のサービス向上のため、アンケートへのご協力をお願いいたします（約2分）。
        <br />
        <strong>ご回答のお礼に、次回使える2,000円OFFクーポン</strong>をお渡しします。
      </p>

      <div className="sv-sec">ご来店について</div>
      <label className="fb-field">
        <span className="fb-label">ご来店日<i>*</i></span>
        <input type="date" value={f.visitDate} onChange={set("visitDate")} max={today} required />
      </label>
      <label className="fb-field">
        <span className="fb-label">担当セラピスト<i>*</i></span>
        <select value={f.therapist} onChange={set("therapist")} required>
          <option value="">--選択してください--</option>
          {therapists.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}
          <option value="わからない・その他">わからない・その他</option>
        </select>
      </label>
      <label className="fb-field">
        <span className="fb-label">コース</span>
        <select value={f.course} onChange={set("course")}>
          <option value="">--選択してください--</option>
          {courses.map((c) => <option key={c} value={c}>{c}</option>)}
        </select>
      </label>

      <div className="sv-sec">ご評価（5段階）</div>
      {SCORES.map(([k, label]) => (
        <fieldset className="fb-field" key={k}>
          <legend className="fb-label">{label}<i>*</i></legend>
          <Stars label={label} value={f.scores[k]} onChange={(n) => setF((x) => ({ ...x, scores: { ...x.scores, [k]: n } }))} />
        </fieldset>
      ))}

      <fieldset className="fb-field">
        <legend className="fb-label">また当店を利用したいと思いますか<i>*</i></legend>
        <div className="fb-levels">
          {AGAIN.map((v) => (
            <label className="fb-radio" key={v}><input type="radio" name="sv-again" checked={f.again === v} onChange={() => setF((x) => ({ ...x, again: v }))} />{v}</label>
          ))}
        </div>
      </fieldset>
      <fieldset className="fb-field">
        <legend className="fb-label">次回のご希望</legend>
        <div className="fb-levels">
          {NEXT.map((v) => (
            <label className="fb-radio" key={v}><input type="radio" name="sv-next" checked={f.next === v} onChange={() => setF((x) => ({ ...x, next: v }))} />{v}</label>
          ))}
        </div>
      </fieldset>
      <label className="fb-field">
        <span className="fb-label">ご友人に当店をすすめたいと思う度合い（0〜10）</span>
        <select value={f.nps} onChange={set("nps")}>
          <option value="">--選択してください--</option>
          {Array.from({ length: 11 }, (_, i) => 10 - i).map((n) => <option key={n} value={n}>{n}{n === 10 ? "（ぜひすすめたい）" : n === 0 ? "（すすめない）" : ""}</option>)}
        </select>
      </label>
      <fieldset className="fb-field">
        <legend className="fb-label">当店を知ったきっかけ（いくつでも）</legend>
        <div className="fb-levels sv-checks">
          {FROM.map((v) => (
            <label className="fb-radio" key={v}><input type="checkbox" checked={f.from.includes(v)} onChange={() => toggleFrom(v)} />{v}</label>
          ))}
        </div>
      </fieldset>

      <div className="sv-sec">ご感想</div>
      <label className="fb-field">
        <span className="fb-label">良かった点</span>
        <textarea value={f.good} onChange={set("good")} rows={4} maxLength={1000} />
      </label>
      <label className="fb-field">
        <span className="fb-label">改善してほしい点</span>
        <textarea value={f.improve} onChange={set("improve")} rows={4} maxLength={1000} />
      </label>
      <label className="fb-field">
        <span className="fb-label">セラピストへのメッセージ</span>
        <textarea value={f.message} onChange={set("message")} rows={3} maxLength={500} />
      </label>

      <div className="sv-sec">クーポンのお受け取り</div>
      <label className="fb-field">
        <span className="fb-label">お名前（ニックネーム可）</span>
        <input value={f.name} onChange={set("name")} maxLength={30} autoComplete="off" />
      </label>
      <label className="fb-field">
        <span className="fb-label">電話番号<i>*</i></span>
        <input type="tel" inputMode="tel" value={f.tel} onChange={set("tel")} maxLength={15} placeholder="09012345678" autoComplete="tel" />
        <span className="sv-note">ご来店時のクーポンの確認だけに使います。お電話やメッセージでのご案内には使いません。</span>
      </label>
      <label className="fb-radio sv-agree">
        <input type="checkbox" checked={f.agree} onChange={(e) => setF((x) => ({ ...x, agree: e.target.checked }))} />
        ご記入の内容は当店のサービス向上とクーポンの確認のためだけに使い、外部には公開しないことに同意します
      </label>

      <div className="fb-hp" aria-hidden="true">
        <label>website<input tabIndex={-1} autoComplete="off" value={f.website} onChange={set("website")} /></label>
      </div>

      {st.error && <p className="fb-err" role="alert">{st.error}</p>}
      <button className="fb-submit" type="submit" disabled={st.sending}>{st.sending ? "送信中…" : "回答してクーポンを受け取る"}</button>
    </form>
  );
}
