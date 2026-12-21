// トップページ（サーバー側）。title・description・canonical はここで付与し、
// 画面本体はクライアントコンポーネント（HomeClient）で描画する。
// 店舗・サイトの構造化データ（JSON-LD）はトップページにだけ出力する。
import HomeClient from "./HomeClient";
import StructuredData from "./_components/StructuredData";
import { pageMetadata } from "./_lib/seo";
import notice from "../data/notice-slide.json";

export const metadata = pageMetadata("home");

// お知らせのスライド（休業など）。表示するかは組み立てるとき（毎時・朝6時台）に日付で決める（営業日＝日本時間 −6時間）
const BIZ_TODAY = new Date(Date.now() + 3 * 3600e3).toISOString().slice(0, 10);
const NOTICE = notice.show === true && (!notice.until || BIZ_TODAY <= notice.until) ? { t: notice.t, img: notice.img, alt: notice.alt } : null;

export default function Home() {
  return (
    <>
      <StructuredData />
      <HomeClient notice={NOTICE} />
    </>
  );
}
