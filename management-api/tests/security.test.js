// Run: node --test management-api/tests. server.js listens when required, so this test runs the
// "security helpers" block of server.js verbatim in vm, and greps the route code for the rest.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const crypto = require('node:crypto');

const src = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
const start = src.indexOf('// --- security helpers (tests extract this block) ---');
const end = src.indexOf('// --- end security helpers ---');
assert.ok(start > 0 && end > start, 'security helpers block not found in server.js');
const ctx = { crypto, Buffer };
vm.runInNewContext(`${src.slice(start, end)}
this.safeEqual = safeEqual; this.setEnvLine = setEnvLine;
this.isValidEnvSetting = isValidEnvSetting; this.splitCliArgs = splitCliArgs;`, ctx);

// Source of one route handler: from its "if (route(req, ...))" line up to the next route.
function handler(method, routePath) {
  const i = src.indexOf(`route(req, '${method}', '${routePath}')`);
  assert.ok(i > 0, `${method} ${routePath} not found`);
  return src.slice(i, src.indexOf('route(req, ', i + 1));
}

test('env value with CR, LF or NUL is rejected', () => {
  for (const v of ['a\nB=1', 'a\rb', 'a\0b']) assert.throws(() => ctx.setEnvLine('A=1\n', 'FOO', v), /Invalid value/);
});
test('env value with $& $` $\' is written literally', () => {
  assert.equal(ctx.setEnvLine('FOO=old\nBAR=1\n', 'FOO', "x$&y$`z$'"), "FOO=x$&y$`z$'\nBAR=1\n");
  assert.equal(ctx.setEnvLine('BAR=1\n', 'FOO', 'v'), 'BAR=1\nFOO=v\n');
});
test('bad env key is rejected', () => {
  for (const k of ['foo', 'A.*', 'A=B', 'A\nB', '', '1A']) assert.throws(() => ctx.setEnvLine('A=1\n', k, 'v'), /Invalid env key/, k);
});
test('CLI command splits on spaces and refuses control characters and empty tokens', () => {
  assert.deepEqual([...ctx.splitCliArgs('models list --json')], ['models', 'list', '--json']);
  assert.deepEqual([...ctx.splitCliArgs('  status  '.trim())], ['status']);
  for (const c of ['status\nid', 'a\rb', 'a\0b', 'a  b', '']) assert.equal(ctx.splitCliArgs(c), null, JSON.stringify(c));
});
test('DOMAIN and CADDY_TLS validators', () => {
  assert.equal(ctx.isValidEnvSetting('DOMAIN', 'claw.example.com'), true);
  for (const d of ['', 'example', 'a b.com', 'x.com\n:80', 'x.com {', 'X.COM']) assert.equal(ctx.isValidEnvSetting('DOMAIN', d), false, d);
  assert.equal(ctx.isValidEnvSetting('CADDY_TLS', ''), true);
  assert.equal(ctx.isValidEnvSetting('CADDY_TLS', 'tls internal'), true);
  assert.equal(ctx.isValidEnvSetting('CADDY_TLS', 'tls off'), false);
  assert.equal(ctx.isValidEnvSetting('OTHER', 'anything'), true);
});
test('token compare helper', () => {
  assert.equal(ctx.safeEqual('abc123', 'abc123'), true);
  assert.equal(ctx.safeEqual('abc124', 'abc123'), false);
  assert.equal(ctx.safeEqual('abc', 'abc123'), false);
  assert.equal(ctx.safeEqual('x', ''), false);
  assert.equal(ctx.safeEqual('x', null), false);
  assert.equal(ctx.safeEqual('é', 'ab'), false); // same string length, different byte length
});

test('/pair checks the gateway token before starting device polling', () => {
  const h = handler('GET', '/pair');
  const check = h.indexOf("safeEqual(token, getEnvValue('OPENCLAW_GATEWAY_TOKEN'))");
  assert.ok(check > 0, '/pair must compare token with the gateway token');
  assert.ok(check < h.indexOf('startDevicePoll'), 'token check must come before polling starts');
  assert.match(h, /recordFailedAuth\(ip\)[\s\S]*403/);
});
test('/api/cli runs the binary without a shell', () => {
  const h = handler('POST', '/api/cli');
  assert.match(h, /splitCliArgs\(command\)/);
  assert.match(h, /execFileSync\(OPENCLAW_BIN, argv,/);
  assert.doesNotMatch(h, /openclawExec\(/);
});
test('provider key tests call curl without a shell', () => {
  assert.equal(src.includes("shell(`curl -s -o /dev/null"), false);
  assert.equal(src.includes("apiKey.replace(/'/g"), false);
});
test('env routes validate keys and values', () => {
  assert.match(handler('DELETE', '/api/env/:key'), /ENV_KEY_RE\.test\(key\)[\s\S]*protectedKeys\.includes\(key\)/);
  assert.match(handler('PUT', '/api/env/:key'), /isValidEnvSetting\(key,[\s\S]*setEnvValue\(key/);
  assert.match(src, /function removeEnvValue\(key\) \{\n  if \(!ENV_KEY_RE\.test\(key\)\)/);
  assert.match(src, /function setEnvValue\(key, value\) \{\n  writeEnvFile\(setEnvLine\(/);
});
test('login limits per username and always verifies the password', () => {
  const h = handler('POST', '/api/auth/login');
  assert.match(h, /isBlocked\(userKey\)/);
  assert.match(h, /recordFailedAuth\(userKey\)/);
  assert.match(h, /const passwordOk = verifyPassword\(password, storedPass\);\n\s*if \(username !== storedUser \|\| !passwordOk\)/);
});

test('DoH lookup does not go through a shell', () => {
  assert.ok(!/shell\(`curl[^`]*dns-query/.test(src), 'curl dns-query still built as a shell string');
});
