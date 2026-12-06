// CloudFront Functions（cloudfront-js-2.0）：/api/* の受け付け（SC3-20 の D4）。
// 見る側の IP が、オーナーの IP（Terraform の templatefile が下の値に埋める）と完全に一致しなければ 403。
// 一致すれば、住所の末尾のスラッシュだけを外して ALB へ送る。API（FastAPI）は末尾のスラッシュを外した住所へ
// 転送するが、CloudFront → ALB が HTTP なので転送先が http:// になり、ブラウザが止める（SC3-20 のレビュー1回目）。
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
  while (uri.length > 1 && uri.charAt(uri.length - 1) === "/") {
    uri = uri.substring(0, uri.length - 1);
  }
  request.uri = uri;
  return request;
}
