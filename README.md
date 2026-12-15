# cloud-astro-test-bed

A small Astro app for testing how Webflow Source and Webflow Cloud handle Astro features. Each case is its own route, so one publish can cover many tests and nobody has to create a new app for each question.

## What is in it

| Route | Purpose |
| --- | --- |
| `/people/ada/` | A content collection entry with `avatar: image()`, rendered through Astro `<Image>` with `widths`, `sizes` and WebP. Includes a direct import of the same PNG as a control, so the two ways of supplying image metadata can be compared. |
| `/people/missing/` | Expected to return 404. |
| `/request?value=...` | An endpoint that reads request-time data. |

## Versions

Astro 7.3.3, `@astrojs/cloudflare` 14.1.7 and Wrangler 4.120.0, pinned in `package.json`. There is no lockfile, so transitive dependencies resolve when you install.

## Run locally

Use Node 24.15.0 (the app needs Node 22.12.0 or later).

```sh
npm install
npm run build
npm run preview
```

## Check a published copy

`verify/probe.mjs` checks status codes, the page body and image attributes for a published base URL. Run its tests with `node --test verify/probe.test.mjs`.

```sh
node verify/probe.mjs "https://<host><mount>" ./out --expect corrected
```

Then fetch the original PNG and each transformed image URL. For each one, check the HTTP status, the Content-Type, that the image fully decodes, and its pixel size. A 200 status alone can hide an HTML fallback.

| Resource | Content-Type | Decoded pixels |
| --- | --- | --- |
| Packaged PNG | image/png | 128 x 96 |
| 32w | image/webp | 32 x 24 |
| 64w and fallback | image/webp | 64 x 48 |
| 96w | image/webp | 96 x 72 |

## Adding a test

Add a new route under `src/pages/` and leave the existing routes unchanged, so earlier results stay comparable. To compare configurations, use a branch per variant and publish each branch separately.

This is a test app, not a template or a production example.

## Questions

Webflow employees can ask in #devel-infra-cloud on Slack.
