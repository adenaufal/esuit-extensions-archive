// Recolours icon.svg from src/brand.ts and rasterises it. Needs Playwright available to Node:
//   NODE_PATH=$(npm root -g) node src/ui/render-icons.mjs
import { createRequire } from 'node:module';
import { readFileSync, writeFileSync } from 'node:fs';
import { brand } from '../brand.ts';

const { chromium } = createRequire(import.meta.url)('playwright');
const svgPath = new URL('./icon.svg', import.meta.url);
const svg = readFileSync(svgPath, 'utf8')
  .replace(/(id="accent"[^>]*fill=")[^"]*/, `$1${brand.accent.light}`)
  .replace(/(<g fill=")[^"]*/, `$1${brand.accent.lightText}`);
writeFileSync(svgPath, svg);

const browser = await chromium.launch();
const page = await browser.newPage();
for (const size of [16, 32, 48, 128]) {
  await page.setViewportSize({ width: size, height: size });
  await page.setContent(`<style>body{margin:0}svg{display:block;width:${size}px;height:${size}px}</style>${svg}`);
  await page.screenshot({ path: new URL(`../../public/icon/${size}.png`, import.meta.url).pathname, omitBackground: true });
}
await browser.close();
