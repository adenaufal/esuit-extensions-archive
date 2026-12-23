# Social Exporter (working name)

Chromium extension (Manifest V3) that saves the posts, comments and media on a social page you have open, then exports them to CSV, Excel or JSON.

This is an independent rewrite. It contains no code from the archived ESUIT extensions in this repository, needs no account, and sends nothing to any server. Results stay in the browser until you export or delete them.

## Supported sites

| Site | Posts | Comments | Reactions | Media download |
| --- | --- | --- | --- | --- |
| Facebook | yes | yes | who reacted | images, and videos with a direct file |
| Instagram | yes | yes | who liked | images, videos |
| Threads | yes | replies | no | images, videos |
| TikTok | yes | yes | no | photo posts; most video links only work inside TikTok |
| X | yes | replies | who liked or reposted, when X shows it | images, MP4 videos |
| YouTube | details only | yes | no | thumbnails only, by design |
| Reddit | yes | yes | no | images, videos with a complete file |

**Not yet verified on the live sites.** The parsers are tested with hand-written data. The sites' formats are undocumented and change, so test each one with a logged-in account before a release.

## How it works

1. `src/entrypoints/interceptor.content.ts` copies responses the site already requested. It makes no requests of its own and skips message pages.
2. `src/platforms/<site>.ts` turns those responses into one shared `Item` format (`src/core/types.ts`).
3. `src/core/run.ts` scrolls the page, removes duplicates and decides when to stop.
4. The background worker stores items in IndexedDB. The dashboard reads and exports them.

To add a site, add its entry to `src/platforms/meta.ts`, write an adapter, register it in `src/platforms/index.ts` and list its pages in `src/entrypoints/popup/pages.ts`.

## Rename or recolour

Edit `src/brand.ts`, then redraw the icons with `NODE_PATH=$(npm root -g) node src/ui/render-icons.mjs`.

## Develop

Needs Node 22 or later.

```sh
npm install
npm run dev      # opens a browser with live reload
npm run build    # writes .output/chrome-mv3, load it unpacked in chrome://extensions
npm run check    # types, unit tests, build, end-to-end test (needs Playwright with Chromium)
```

## Limits

- It saves only what the page shows you. It does not get around logins, privacy settings, paywalls or DRM.
- If you reach a page by clicking inside the site, its first items can be missing. Reload the page before you export.
- Site terms may restrict automated collection, and exports can contain personal data. You are responsible for how you use them.
