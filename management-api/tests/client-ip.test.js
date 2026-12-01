// Chạy: node --test management-api/tests. Giới hạn đoán mật khẩu theo IP (getClientIP / isWhitelisted của server.js).
// server.js tự listen khi nạp, nên bài kiểm lấy nguyên văn đoạn từ "const ALLOWED_IPS" tới hết isWhitelisted rồi chạy trong vm.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const src = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
const start = src.indexOf('const ALLOWED_IPS');
const end = src.indexOf('\n}\n', src.indexOf('function isWhitelisted')) + 3;
assert.ok(start > 0 && end > start, 'không tìm thấy ALLOWED_IPS … isWhitelisted trong server.js');
const ctx = {};
vm.runInNewContext(`${src.slice(start, end)}\nthis.getClientIP = getClientIP; this.isWhitelisted = isWhitelisted;`, ctx);
const req = (remoteAddress, xff) => ({ socket: { remoteAddress }, headers: xff ? { 'x-forwarded-for': xff } : {} });

test('qua Caddy (loopback): IP là client thật Caddy ghi vào X-Forwarded-For', () => {
  assert.equal(ctx.getClientIP(req('127.0.0.1', '8.8.8.8')), '8.8.8.8');
  assert.equal(ctx.getClientIP(req('::ffff:127.0.0.1', '1.1.1.1')), '1.1.1.1');
});
test('kết nối thẳng từ ngoài: bỏ qua X-Forwarded-For người gọi tự đặt', () => {
  assert.equal(ctx.getClientIP(req('::ffff:45.1.2.3', '103.130.216.5')), '45.1.2.3');
});
test('loopback và dải VPS khách không được miễn giới hạn', () => {
  for (const ip of ['127.0.0.1', '::1', '103.241.42.201', '103.130.218.210', '8.8.8.8']) assert.equal(ctx.isWhitelisted(ip), false, ip);
});
test('máy chủ Tino vẫn được miễn', () => {
  for (const ip of ['103.130.216.5', '103.130.217.10']) assert.equal(ctx.isWhitelisted(ip), true, ip);
});
test('đi qua Caddy với X-Forwarded-For giả IP Tino vẫn bị giới hạn khi client thật là người ngoài', () => {
  // Caddy ghi đè header bằng IP thật nên giá trị cuối là IP thật; nếu header có nhiều giá trị, chỉ tin giá trị cuối.
  assert.equal(ctx.isWhitelisted(ctx.getClientIP(req('127.0.0.1', '103.130.216.5, 45.1.2.3'))), false);
});
