import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { access, mkdtemp, symlink } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { checkEcho, checkPageBody, resolveUrl } from './probe.mjs';

const probePath = fileURLToPath(new URL('./probe.mjs', import.meta.url));
const run = promisify(execFile);

const IMG =
  '<img src="/_image?w=64" srcset="/_image?w=32 32w, /_image?w=64 64w, /_image?w=96 96w" sizes="64px" alt="Fixture avatar" width="64" height="48">';
const MARKER = '<p>End of SOUR-10648 fixture page</p>';
const page = ({ heading = 'Fixture Ada', img = IMG, tail = '</body></html>', marker = MARKER } = {}) =>
  `<!doctype html><html><body><h1>${heading}</h1>${img}${marker}${tail}`;

test('passes a complete page', () => assert.deepEqual(checkPageBody(page()), []));
test('accepts closing tags after the marker', () =>
  assert.deepEqual(checkPageBody(page({ tail: '\n</body>\n</html>\n' })), []));
test('fails a truncated body', () => {
  const truncated = `<!doctype html><html><body><h1>Fixture Ada</h1>${IMG}`;
  assert.ok(checkPageBody(truncated).some((m) => m.includes('End of SOUR-10648 fixture page')));
});
test('fails when the marker precedes the image', () => {
  const body = `<html><body><h1>Fixture Ada</h1>${MARKER}${IMG}</body></html>`;
  assert.ok(checkPageBody(body).some((m) => m.includes('after the image')));
});
test('fails a wrong heading', () =>
  assert.ok(checkPageBody(page({ heading: 'Other' })).some((m) => m.includes('Fixture Ada'))));
test('fails missing srcset widths', () => {
  const img = IMG.replace(', /_image?w=96 96w', '');
  assert.ok(checkPageBody(page({ img })).some((m) => m.includes('96w')));
});
test('single mode rejects a srcset', () =>
  assert.ok(checkPageBody(page(), { image: 'single' }).some((m) => m.includes('unexpected srcset'))));
test('skips image checks in text-only mode', () => {
  const body = `<html><body><h1>Fixture Ada</h1>${MARKER}</body></html>`;
  assert.deepEqual(checkPageBody(body, { image: 'none' }), []);
});
test('checkEcho passes the matching value', () => assert.deepEqual(checkEcho({ value: 'first' }, 'first'), []));
test('checkEcho fails a different or missing value', () => {
  assert.equal(checkEcho({ value: 'first' }, 'second').length, 1);
  assert.equal(checkEcho({}, 'second').length, 1);
});
test('resolveUrl keeps the mount prefix', () => {
  assert.equal(resolveUrl('http://h:1/app', 'people/ada/'), 'http://h:1/app/people/ada/');
  assert.equal(resolveUrl('http://h:1/app/', '/request?value=first'), 'http://h:1/app/request?value=first');
  assert.equal(resolveUrl('http://h:1', 'people/ada/'), 'http://h:1/people/ada/');
});

/** Serve the fixture under `prefix`; every path outside the prefix is a 404, as with a dropped mount. */
async function serve({
  prefix = '',
  ada = () => [200, page()],
  missing = () => [404, ''],
  echo = (value) => [200, JSON.stringify({ value }), 'application/json'],
  hang = false,
} = {}) {
  const server = createServer((req, res) => {
    if (hang) return; // accept the connection and never answer
    const url = new URL(req.url, 'http://x');
    const send = ([status, body, type = 'text/html']) => {
      res.writeHead(status, { 'content-type': type });
      res.end(body);
    };
    if (!url.pathname.startsWith(`${prefix}/`)) return send([404, '']);
    const path = url.pathname.slice(prefix.length);
    if (path === '/people/ada/') return send(ada());
    if (path === '/people/missing/') return send(missing());
    if (path === '/request') return send(echo(url.searchParams.get('value')));
    return send([404, '']);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    base: `http://127.0.0.1:${server.address().port}`,
    close: () => {
      server.closeAllConnections();
      server.close();
    },
  };
}

async function cliWith(env, base, ...flags) {
  const out = await mkdtemp(join(tmpdir(), 'probe-'));
  try {
    const { stdout, stderr } = await run(process.execPath, [probePath, base, out, ...flags], {
      env: { ...process.env, ...env },
    });
    return { code: 0, stdout, stderr, out };
  } catch (error) {
    return { code: error.code, stdout: error.stdout, stderr: error.stderr, out };
  }
}

const cli = (base, ...flags) => cliWith({}, base, ...flags);

test('CLI passes a correct stock server and saves the responses', async () => {
  const server = await serve();
  const result = await cli(server.base);
  server.close();
  assert.equal(result.code, 0);
  assert.match(result.stdout, /PASS/);
  await access(join(result.out, 'ada-1.body'));
  await access(join(result.out, 'echo-second.headers'));
});

test('CLI fails when the known slug returns 500', async () => {
  const server = await serve({ ada: () => [500, ''] });
  const result = await cli(server.base);
  server.close();
  assert.equal(result.code, 1);
  assert.match(result.stdout, /FAIL: ada-1: expected status 200, got 500/);
  assert.match(result.stdout, /FAIL: ada-2: expected status 200, got 500/);
});

test('CLI fails a 200 with a truncated body', async () => {
  const server = await serve({ ada: () => [200, `<h1>Fixture Ada</h1>${IMG}`] });
  const result = await cli(server.base);
  server.close();
  assert.equal(result.code, 1);
  assert.match(result.stdout, /FAIL: ada-1: missing marker/);
});

test('CLI resolves requests under a nested mount', async () => {
  const server = await serve({ prefix: '/app' });
  const mounted = await cli(`${server.base}/app`);
  const unmounted = await cli(server.base);
  server.close();
  assert.equal(mounted.code, 0);
  assert.equal(unmounted.code, 1);
});

test('CLI accepts the forced-server row: 500 empty bodies, working echo', async () => {
  const server = await serve({ ada: () => [500, ''], missing: () => [500, ''] });
  const result = await cli(server.base, '--expect', 'forced-server');
  server.close();
  assert.equal(result.code, 0);
});

test('CLI still runs when invoked through a symlinked directory', async () => {
  const server = await serve();
  const link = join(await mkdtemp(join(tmpdir(), 'probe-link-')), 'verify');
  await symlink(dirname(probePath), link);
  const out = await mkdtemp(join(tmpdir(), 'probe-'));
  const { stdout } = await run(process.execPath, [join(link, 'probe.mjs'), server.base, out]);
  server.close();
  assert.match(stdout, /PASS/);
});

test('CLI fails when the echo returns the same value for both requests', async () => {
  const server = await serve({ echo: () => [200, JSON.stringify({ value: 'first' }), 'application/json'] });
  const result = await cli(server.base);
  server.close();
  assert.equal(result.code, 1);
  assert.match(result.stdout, /FAIL: echo-second: expected value second, got "first"/);
});

test('CLI fails when the unknown slug returns 200', async () => {
  const server = await serve({ missing: () => [200, page()] });
  const result = await cli(server.base);
  server.close();
  assert.equal(result.code, 1);
  assert.match(result.stdout, /FAIL: missing: expected status 404, got 200/);
});

test('CLI fails the forced-server row when a 500 has a body', async () => {
  const server = await serve({ ada: () => [500, 'boom'], missing: () => [500, ''] });
  const result = await cli(server.base, '--expect', 'forced-server');
  server.close();
  assert.equal(result.code, 1);
  assert.match(result.stdout, /FAIL: ada-1: expected an empty body/);
});

test('CLI applies the forced-prerender and corrected profiles', async () => {
  const noSrcset = page({ img: IMG.replace(/ srcset="[^"]*"/, '') });
  const single = await serve({ ada: () => [200, noSrcset] });
  const prerender = await cli(single.base, '--expect', 'forced-prerender');
  const asStock = await cli(single.base);
  single.close();
  assert.equal(prerender.code, 0);
  assert.equal(asStock.code, 1);
  assert.match(asStock.stdout, /srcset missing 32w/);

  const full = await serve();
  const corrected = await cli(full.base, '--expect', 'corrected');
  const asPrerender = await cli(full.base, '--expect', 'forced-prerender');
  full.close();
  assert.equal(corrected.code, 0);
  assert.equal(asPrerender.code, 1);
  assert.match(asPrerender.stdout, /unexpected srcset/);
});

test('CLI --text-only skips the image checks', async () => {
  const textOnly = `<html><body><h1>Fixture Ada</h1>${MARKER}</body></html>`;
  const server = await serve({ ada: () => [200, textOnly] });
  const withFlag = await cli(server.base, '--text-only');
  const withoutFlag = await cli(server.base);
  server.close();
  assert.equal(withFlag.code, 0);
  assert.equal(withoutFlag.code, 1);
  assert.match(withoutFlag.stdout, /missing avatar <img>/);
});

test('CLI rejects an unknown or missing --expect value', async () => {
  const server = await serve();
  const unknown = await cli(server.base, '--expect', 'nope');
  const missing = await cli(server.base, '--expect');
  server.close();
  assert.notEqual(unknown.code, 0);
  assert.match(unknown.stderr, /unknown profile nope/);
  assert.notEqual(missing.code, 0);
  assert.match(missing.stderr, /unknown profile/);
});

test('CLI fails instead of hanging when the server never answers', async () => {
  const server = await serve({ hang: true });
  const result = await cliWith({ PROBE_TIMEOUT_MS: '300' }, server.base);
  server.close();
  assert.equal(result.code, 1);
  assert.match(result.stdout, /FAIL: ada-1: request failed/);
});
