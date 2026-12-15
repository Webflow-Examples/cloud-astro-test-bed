// HTML-only probe for the SOUR-10648 fixture. It checks status codes, the page
// heading, the marker position, image attributes and the /request echo. It does
// not fetch or decode image bytes: the hosted owner does that by hand (see README).
import { realpathSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const MARKER = 'End of SOUR-10648 fixture page';

/** Per-request timeout, so a server that accepts a connection but never answers fails the probe instead of hanging it. */
const TIMEOUT_MS = Number(process.env.PROBE_TIMEOUT_MS ?? 10000);

/** Expected outcome per baseline row. `image` is the page-check mode; `emptyBody` means 500 bodies are empty. */
export const PROFILES = {
  stock: { ada: 200, missing: 404, echo: 200, image: 'srcset' },
  corrected: { ada: 200, missing: 404, echo: 200, image: 'srcset' },
  'forced-prerender': { ada: 200, missing: 404, echo: 200, image: 'single' },
  'forced-server': { ada: 500, missing: 500, echo: 200, image: null, emptyBody: true },
};

const REQUESTS = [
  { name: 'ada-1', path: 'people/ada/', kind: 'ada' },
  { name: 'ada-2', path: 'people/ada/', kind: 'ada' },
  { name: 'missing', path: 'people/missing/', kind: 'missing' },
  { name: 'echo-first', path: 'request?value=first', kind: 'echo', value: 'first' },
  { name: 'echo-second', path: 'request?value=second', kind: 'echo', value: 'second' },
];

/** Join a path onto a base URL without dropping the base's mount prefix (`http://h/app` + `people/ada/`). */
export function resolveUrl(base, path) {
  const root = base.endsWith('/') ? base : `${base}/`;
  return new URL(path.replace(/^\/+/, ''), root).href;
}

/**
 * Check a rendered page. `image` is `'srcset'` (64x48 with 32w, 64w, 96w), `'single'`
 * (64x48, no srcset) or `'none'` (text-only variant). Never asserts the response ends with the marker.
 */
export function checkPageBody(body, { image = 'srcset' } = {}) {
  const failures = [];
  if (!/<h1[^>]*>\s*Fixture Ada\s*<\/h1>/.test(body)) failures.push('missing heading Fixture Ada');
  const markerAt = body.indexOf(MARKER);
  if (markerAt === -1) failures.push(`missing marker "${MARKER}"`);
  if (image === 'none') return failures;

  const img = body.match(/<img\b[^>]*\balt="Fixture avatar"[^>]*>/);
  if (!img) return [...failures, 'missing avatar <img>'];
  const tag = img[0];
  if (!/\swidth="64"/.test(tag)) failures.push('image width is not 64');
  if (!/\sheight="48"/.test(tag)) failures.push('image height is not 48');
  const srcset = tag.match(/\ssrcset="([^"]*)"/);
  if (image === 'srcset') {
    for (const descriptor of ['32w', '64w', '96w']) {
      if (!srcset || !new RegExp(`\\s${descriptor}(?=,|\\s|$)`).test(srcset[1])) {
        failures.push(`srcset missing ${descriptor}`);
      }
    }
  } else if (srcset) {
    failures.push('unexpected srcset');
  }
  if (markerAt !== -1 && markerAt < img.index + tag.length) failures.push('marker must appear after the image');
  return failures;
}

/** Check one `/request` JSON body echoes the value that was requested. */
export function checkEcho(json, value) {
  return json?.value === value ? [] : [`expected value ${value}, got ${JSON.stringify(json?.value)}`];
}

/** Fetch every fixture request, save status, headers and body under `outDir`, and return the failures. */
export async function runProbe({ baseUrl, outDir, profile, textOnly = false }) {
  const expected = PROFILES[profile];
  if (!expected) throw new Error(`unknown profile ${profile}`);
  await mkdir(outDir, { recursive: true });
  const failures = [];
  for (const request of REQUESTS) {
    const fail = (message) => failures.push(`${request.name}: ${message}`);
    let response;
    let body;
    try {
      response = await fetch(resolveUrl(baseUrl, request.path), {
        redirect: 'manual',
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      body = await response.text();
    } catch (error) {
      fail(`request failed: ${error.message}`);
      continue;
    }
    await writeFile(join(outDir, `${request.name}.status`), `${response.status}\n`);
    const headers = [...response.headers].map(([key, value]) => `${key}: ${value}`).join('\n');
    await writeFile(join(outDir, `${request.name}.headers`), `${headers}\n`);
    await writeFile(join(outDir, `${request.name}.body`), body);

    const wantStatus = expected[request.kind];
    if (response.status !== wantStatus) fail(`expected status ${wantStatus}, got ${response.status}`);
    if (expected.emptyBody && request.kind !== 'echo' && body !== '') fail('expected an empty body');
    if (request.kind === 'ada' && response.status === 200) {
      const image = textOnly ? 'none' : expected.image;
      for (const message of checkPageBody(body, { image })) fail(message);
    }
    if (request.kind === 'echo' && response.status === 200) {
      let json;
      try {
        json = JSON.parse(body);
      } catch {
        fail('body is not JSON');
        continue;
      }
      for (const message of checkEcho(json, request.value)) fail(message);
    }
  }
  return failures;
}

function parseArgs(argv) {
  const positional = argv.filter((arg, i) => !arg.startsWith('--') && argv[i - 1] !== '--expect');
  const expectAt = argv.indexOf('--expect');
  return {
    baseUrl: positional[0],
    outDir: positional[1],
    profile: expectAt === -1 ? 'stock' : argv[expectAt + 1],
    textOnly: argv.includes('--text-only'),
  };
}

// Compare real paths: a symlinked temp directory (macOS /var) must not turn the CLI into a silent no-op.
if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  const options = parseArgs(process.argv.slice(2));
  if (!options.baseUrl || !options.outDir) {
    console.error('usage: node verify/probe.mjs <baseUrl> <outDir> [--expect <profile>] [--text-only]');
    process.exit(2);
  }
  const failures = await runProbe(options);
  if (failures.length === 0) {
    console.log('PASS');
  } else {
    for (const failure of failures) console.log(`FAIL: ${failure}`);
    process.exit(1);
  }
}
