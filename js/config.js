/* サイトの設定
 * mode: "local"  … 試作版。注文はこのブラウザ(localStorage)にだけ保存される
 *       "sheets" … Googleスプレッドシート連携（あとで実装。endpoint に Apps Script のURLを入れる）
 */
window.LIENS_CONFIG = {
  siteName: "Liens FC ポータル",
  mode: "sheets",
  endpoint: "https://script.google.com/macros/s/AKfycbwgKn2BB037v4b9HLvJ0peP3oPM51d5mIYdywYhxbi98HF9wr674ukKXp1qaIOfSLkG/exec",
  statuses: ["受付", "製作中", "完了", "受け渡し済み", "キャンセル"],
};
