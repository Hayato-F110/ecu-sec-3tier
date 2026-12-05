// CloudFront Functions（cloudfront-js-2.0）：画面（S3）の受け付け（SC3-20 の D4・D5）。
// 1. 見る側の IP が、オーナーの IP（Terraform の templatefile が下の値に埋める）と完全に一致しなければ 403
// 2. 画面の中の住所（/ecus/3 など。拡張子がなく /assets/ の下でない）を /index.html に読み替える。
//    /assets/ の下は読み替えない（ないファイルに HTML を返すと、nosniff で JS が止まる。nginx.conf と同じ理由）
// テスト：tests/infra/functions.test.mjs（F1・F2）
// 書き方：https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/functions-event-structure.html
var OWNER_IP = "${owner_ip}";

function handler(event) {
  var ip = event.viewer && event.viewer.ip;
  if (ip !== OWNER_IP) {
    return { statusCode: 403, statusDescription: "Forbidden" };
  }
  var request = event.request;
  var uri = request.uri;
  var last = uri.substring(uri.lastIndexOf("/") + 1);
  if (uri.indexOf("/assets/") !== 0 && last.indexOf(".") === -1) {
    request.uri = "/index.html";
  }
  return request;
}
