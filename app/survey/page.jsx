// お客様アンケート（/survey/）。URL を知っている人だけが開くページ（メニュー・サイトマップに載せず、検索にも出さない）。
// 回答すると、次回使える2,000円OFFのクーポン番号を発行して画面に出す（サーバー：apps-script/booking/Code.gs の surveySubmit_）。
import SiteChrome from "../_components/SiteChrome";
import SurveyForm from "./SurveyForm";
import { buildMetadata } from "../_lib/seo";
import { byRank } from "../_components/rank";
import roster from "../../data/roster.json";
import price from "../../data/price.json";

export const metadata = buildMetadata({
  path: "survey/",
  title: "お客様アンケート｜AROMA DIAMOND",
  description: "ご来店いただいたお客様へのアンケートです。ご回答のお礼に、次回使えるクーポンをお渡ししています。",
  index: false,
});

const THERAPISTS = byRank(roster.filter((t) => t && t.name)).map((t) => ({ value: t.name, label: t.nameFull || t.name }));
const COURSES = price.courses.map((c) => c.title);

export default function Survey() {
  return (
    <div className="stage">
      <div className="device" style={{ background: "#f4efe7 url(../bg-marble.jpg) top center / 100% auto repeat" }}>
        <div className="page-head">
          <div className="ph-en">Questionnaire</div>
          <h1 className="ph-jp">お客様アンケート</h1>
        </div>
        <SurveyForm therapists={THERAPISTS} courses={COURSES} />
        <SiteChrome base="../" />
      </div>
    </div>
  );
}
