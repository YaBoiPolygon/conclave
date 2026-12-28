/**
 * Screenshots cards the way T3 Code shows them: its default theme values, 728 px
 * on desktop and 360 px on a phone, light and dark.
 *
 *   npx tsx scripts/shoot.ts <folder with .html cards> <output folder> [name …]
 */
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { findBrowser } from '../packages/core/src/council/verify.js';

// T3 Code's default palettes (packages/shared/src/themePalettes.ts and htmlRender.ts, 2026-12).
const shared = { '--radius': '0.625rem', '--success': '#10b981', '--font-sans': '-apple-system, "Segoe UI", system-ui, sans-serif', '--font-mono': 'Menlo, monospace' };
const THEMES = {
  light: { ...shared, '--background': '#fcfcfc', '--foreground': '#27272a', '--muted': '#fafafa', '--muted-foreground': '#71717b', '--card': '#ffffff', '--border': '#e4e4e7', '--primary': '#1b4ed8', '--success-foreground': '#047857', '--warning': '#fe9a00', '--warning-foreground': '#bb4d00', '--destructive': '#fb2c36', '--destructive-foreground': '#c10007', '--chart-1': '#1b4ed8', '--chart-2': '#0d9488', '--chart-3': '#d97706', '--chart-4': '#9333ea', '--chart-5': '#e11d48', '--chart-6': '#65a30d' },
  dark: { ...shared, '--background': '#0a0a0a', '--foreground': '#f5f5f5', '--muted': '#111111', '--muted-foreground': '#818181', '--card': '#111111', '--border': '#191919', '--primary': '#346bf1', '--success-foreground': '#34d399', '--warning': '#fe9a00', '--warning-foreground': '#ffb900', '--destructive': '#fb414a', '--destructive-foreground': '#ff6467', '--chart-1': '#346bf1', '--chart-2': '#2dd4bf', '--chart-3': '#fbbf24', '--chart-4': '#c084fc', '--chart-5': '#fb7185', '--chart-6': '#a3e635' },
};

const [from = '.', to = 'shots', ...names] = process.argv.slice(2);
fs.mkdirSync(to, { recursive: true });
const found = await findBrowser();
if (!found) throw new Error('No browser found.');
const browser = await chromium.launch({ executablePath: found.path, env: { ...(process.env as Record<string, string>), TMPDIR: '/tmp' }, args: ['--disable-gpu'] });
let bad = 0;
for (const file of fs.readdirSync(from).filter((f) => f.endsWith('.html') && (names.length === 0 || names.includes(f.slice(0, -5))))) {
  const html = fs.readFileSync(path.join(from, file), 'utf8').replace(/<img src="(\/[^"]+)"/g, (_, p: string) => `<img src="data:image/jpeg;base64,${fs.readFileSync(p).toString('base64')}"`);
  for (const [theme, vars] of Object.entries(THEMES)) {
    for (const width of [728, 360]) {
      const page = await browser.newPage({ viewport: { width, height: 200 }, deviceScaleFactor: 2, colorScheme: theme as 'light' | 'dark' });
      const base = `<style>:root{color-scheme:${theme};${Object.entries(vars).map(([k, v]) => `${k}:${v}`).join(';')}}html{padding:8px;background:var(--background)}</style>`;
      await page.setContent(html.replace('<head>', `<head>${base}`));
      const size = await page.evaluate(() => {
        const d = (globalThis as unknown as { document: { documentElement: { scrollWidth: number; clientWidth: number; scrollHeight: number } } }).document.documentElement;
        return { over: d.scrollWidth - d.clientWidth, height: d.scrollHeight };
      });
      if (size.over > 0) bad++;
      console.log(`${file} ${theme} ${width}: ${size.height}px${size.over > 0 ? `, ${size.over}px TOO WIDE` : ''}`);
      await page.screenshot({ path: path.join(to, `${file.slice(0, -5)}-${theme}-${width}.png`), fullPage: true });
      await page.close();
    }
  }
}
await browser.close();
process.exitCode = bad > 0 ? 1 : 0;
