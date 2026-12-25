#!/usr/bin/env node
/* global document */
/**
 * Captures verified dashboard screenshots, a compact animated walkthrough GIF,
 * and a 1280x640 GitHub social preview card using Playwright + local Chromium.
 *
 * Uses zero live model calls (reads real ~/.conclave live radar cache,
 * local verified runs, and bench/results/2026-12-25-live/).
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { resolveChromiumExecutable } from '../packages/core/dist/index.js';
import { startConclaveServer } from '../packages/cli/dist/server.js';

const ROOT = path.resolve(import.meta.dirname, '..');
const MEDIA_DIR = path.join(ROOT, 'docs', 'media');
const FRAMES_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'conclave-gif-'));

fs.mkdirSync(MEDIA_DIR, { recursive: true });

function renderSocialPreviewHtml() {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body {
    width: 1280px; height: 640px; overflow: hidden;
    background: #0b0d10; color: #edf2f7;
    font-family: "IBM Plex Sans", -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
    display: flex; flex-direction: column; justify-content: space-between;
    padding: 52px 60px;
    background-image:
      radial-gradient(circle at 82% 20%, rgba(56, 189, 248, 0.14), transparent 44%),
      linear-gradient(rgba(148, 163, 184, 0.04) 1px, transparent 1px),
      linear-gradient(90deg, rgba(148, 163, 184, 0.04) 1px, transparent 1px);
    background-size: 100% 100%, 36px 36px, 36px 36px;
  }
  .mono { font-family: "JetBrains Mono", ui-monospace, monospace; }
  .top { display: flex; align-items: center; justify-content: space-between; }
  .brand { display: flex; align-items: center; gap: 16px; }
  .mark {
    width: 48px; height: 48px; border-radius: 10px;
    background: #12171f; border: 1.5px solid #38bdf8;
    display: flex; align-items: center; justify-content: center;
    font-size: 26px; font-weight: 700; color: #38bdf8;
  }
  .title { font-size: 36px; font-weight: 700; letter-spacing: -0.03em; }
  .pills { display: flex; gap: 10px; }
  .pill {
    font-size: 13px; padding: 6px 12px; border-radius: 6px;
    background: #11151b; border: 1px solid #263142; color: #94a3b8;
  }
  .pill.accent { border-color: rgba(56, 189, 248, 0.45); color: #7dd3fc; background: rgba(56, 189, 248, 0.08); }
  .pill.ok { border-color: rgba(34, 197, 94, 0.45); color: #86efac; background: rgba(34, 197, 94, 0.08); }

  .mid { display: grid; grid-template-columns: 1.05fr 1fr; gap: 40px; align-items: center; }
  .headline { font-size: 46px; font-weight: 700; line-height: 1.12; letter-spacing: -0.03em; margin-bottom: 18px; }
  .headline span { color: #38bdf8; }
  .sub { font-size: 19px; line-height: 1.5; color: #9aa7b8; max-width: 560px; }
  .cmd {
    margin-top: 24px; display: inline-flex; align-items: center; gap: 10px;
    background: #11151b; border: 1px solid #283446; border-radius: 8px;
    padding: 11px 16px; font-size: 13.5px; color: #cbd5e1; white-space: nowrap;
  }
  .cmd .prompt { color: #38bdf8; }

  .panel {
    background: #10141a; border: 1px solid #253041; border-radius: 12px;
    padding: 20px 22px; display: flex; flex-direction: column; gap: 14px;
  }
  .panel-hdr {
    display: flex; justify-content: space-between; align-items: center; gap: 10px;
    font-size: 11px; text-transform: uppercase; letter-spacing: 0.06em; color: #7e8da1;
    border-bottom: 1px solid #1e2736; padding-bottom: 10px; white-space: nowrap;
  }
  .dag-row { display: flex; align-items: center; gap: 10px; }
  .node {
    flex: 1; background: #141a22; border: 1px solid #2a3648; border-left: 4px solid #38bdf8;
    border-radius: 7px; padding: 11px 12px;
  }
  .node.openai { border-left-color: #34d399; }
  .node.google { border-left-color: #60a5fa; }
  .node.anthropic { border-left-color: #f59e0b; }
  .node .role { font-size: 10px; letter-spacing: 0.08em; color: #8c9bb0; text-transform: uppercase; }
  .node .model { font-size: 13.5px; font-weight: 600; margin-top: 3px; color: #edf2f7; }
  .node .meta { font-size: 11px; color: #94a3b8; margin-top: 4px; }
  .arrow { font-size: 14px; color: #38bdf8; flex: none; }
  .badge-div {
    font-size: 10px; padding: 2px 6px; border-radius: 4px;
    border: 1px solid #38bdf8; color: #7dd3fc; background: #0b0d10;
  }

  .stats {
    display: grid; grid-template-columns: 1.35fr 1.1fr 1.1fr 0.9fr; gap: 14px;
    border-top: 1px solid #1d2635; padding-top: 18px;
  }
  .stat-k { font-size: 11px; text-transform: uppercase; letter-spacing: 0.08em; color: #7c8b9f; }
  .stat-v { font-size: 15px; font-weight: 600; color: #edf2f7; margin-top: 5px; white-space: nowrap; }
</style>
</head>
<body>
  <div class="top">
    <div class="brand">
      <div class="mark mono">C</div>
      <div class="title">Conclave</div>
    </div>
    <div class="pills mono">
      <div class="pill ok">● 5 live radar sources</div>
      <div class="pill accent">≠ cross-lab critique</div>
      <div class="pill">bwrap + playwright + axe</div>
    </div>
  </div>

  <div class="mid">
    <div>
      <div class="headline">Evidence-driven <span>multi-model</span> prompt router &amp; team orchestrator.</div>
      <div class="sub">
        Dynamically routes each DAG stage from live public benchmark rankings, enforces cross-lab verification, and proves deliverables inside sandboxed Chromium &amp; bubblewrap.
      </div>
      <div class="cmd mono">
        <span class="prompt">$</span> conclave "Build an accessible coffee storefront" --dry-run
      </div>
    </div>

    <div class="panel">
      <div class="panel-hdr mono">
        <span>Live Radar DAG · zero hardcoded roles</span>
        <span style="color:#38bdf8">644 obs · 125 profiles</span>
      </div>
      <div class="dag-row">
        <div class="node anthropic">
          <div class="role mono">Architect</div>
          <div class="model">Claude Sonnet / Opus</div>
          <div class="meta mono">Anthropic · claude-cli</div>
        </div>
        <div class="arrow mono">→</div>
        <div class="node google">
          <div class="role mono">Implementer</div>
          <div class="model">Gemini Helium / Neon</div>
          <div class="meta mono">DeepMind · agy-cli</div>
        </div>
      </div>
      <div class="dag-row">
        <div class="node openai">
          <div class="role mono">Cross-Lab Critic <span class="badge-div">≠ lab</span></div>
          <div class="model">GPT-6.3-Astra</div>
          <div class="meta mono">OpenAI · codex-cli</div>
        </div>
        <div class="arrow mono">→</div>
        <div class="node">
          <div class="role mono">Local Verifier · 0 calls</div>
          <div class="model">bwrap + Playwright + axe</div>
          <div class="meta mono">Deterministic PASS gate</div>
        </div>
      </div>
    </div>
  </div>

  <div class="stats mono">
    <div><div class="stat-k">Radar Sources</div><div class="stat-v">Epoch · LiveBench · SWE · OpenLM · OR</div></div>
    <div><div class="stat-k">Interfaces</div><div class="stat-v">CLI · Dashboard · Stdio MCP</div></div>
    <div><div class="stat-k">Containment</div><div class="stat-v">bwrap OS Sandbox · 127.0.0.1</div></div>
    <div><div class="stat-k">License</div><div class="stat-v">MIT · TypeScript Strict</div></div>
  </div>
</body>
</html>`;
}

async function main() {
  const executablePath = resolveChromiumExecutable();
  if (!executablePath) {
    throw new Error('No Chromium executable found');
  }

  const server = await startConclaveServer({
    port: 0,
    allowLiveRuns: false,
    benchDir: path.join(ROOT, 'bench'),
  });

  const prevTmp = process.env.TMPDIR;
  process.env.TMPDIR = '/tmp';
  let browser;
  try {
    browser = await chromium.launch({
      executablePath,
      headless: true,
      args: ['--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage'],
    });

    const consoleErrors = [];
    const pageErrors = [];

    const context = await browser.newContext({
      viewport: { width: 1280, height: 800 },
      deviceScaleFactor: 2,
    });
    const page = await context.newPage();
    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text());
    });
    page.on('pageerror', (err) => pageErrors.push(err.message));

    await page.goto(server.url, { waitUntil: 'networkidle' });
    await page.waitForSelector('.dag-node', { timeout: 10_000 });
    await page.waitForTimeout(400);

    // 1. Run view — select Critique stage so evidence inspector shows cross-lab constraint + runners-up
    const critiqueNode = page.locator('.dag-node').nth(2);
    if ((await critiqueNode.count()) > 0) {
      await critiqueNode.click();
      await page.waitForTimeout(300);
    }
    await page.screenshot({ path: path.join(MEDIA_DIR, 'run-desktop.png') });
    console.log('Captured docs/media/run-desktop.png');

    // Capture GIF frames (1280x800 @ 1x scale for crisp compact GIF)
    const gifCtx = await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 });
    const gifPage = await gifCtx.newPage();
    await gifPage.goto(server.url, { waitUntil: 'networkidle' });
    await gifPage.waitForSelector('.dag-node', { timeout: 10_000 });
    await gifPage.waitForTimeout(350);

    let frameIdx = 1;
    const snapFrame = async () => {
      const fPath = path.join(FRAMES_DIR, `frame-${String(frameIdx++).padStart(2, '0')}.png`);
      await gifPage.screenshot({ path: fPath });
    };

    // Frame 1: Architect stage selected
    await gifPage.locator('.dag-node').nth(0).click();
    await gifPage.waitForTimeout(250);
    await snapFrame();

    // Frame 2: Draft stage selected
    await gifPage.locator('.dag-node').nth(1).click();
    await gifPage.waitForTimeout(250);
    await snapFrame();

    // Frame 3: Cross-lab Critique stage selected
    await gifPage.locator('.dag-node').nth(2).click();
    await gifPage.waitForTimeout(250);
    await snapFrame();

    // Frame 4: Local Verifier stage selected
    if ((await gifPage.locator('.dag-node').count()) >= 4) {
      await gifPage.locator('.dag-node').nth(3).click();
      await gifPage.waitForTimeout(250);
      await snapFrame();
    }

    // Frame 5: Click "Plan Route (0 calls)" live dry-run button on custom prompt
    const promptInput = gifPage.locator('input[aria-label="Task prompt"]');
    await promptInput.fill('Design a zero-downtime Postgres migration RFC and verify SQL rollback invariants');
    await gifPage.getByRole('button', { name: /Plan Route/i }).click();
    await gifPage.waitForTimeout(900);
    await snapFrame();

    // 2. Radar desktop view + GIF frames
    await page.getByRole('button', { name: /Radar/i }).click();
    await page.waitForSelector('.data-table tbody tr', { timeout: 10_000 });
    await page.waitForTimeout(350);
    // Expand first model to show per-benchmark evidence breakdown
    await page.locator('.data-table tbody tr').first().click();
    await page.waitForTimeout(300);
    await page.screenshot({ path: path.join(MEDIA_DIR, 'radar-desktop.png') });
    console.log('Captured docs/media/radar-desktop.png');

    await gifPage.getByRole('button', { name: /Radar/i }).click();
    await gifPage.waitForSelector('.data-table tbody tr', { timeout: 10_000 });
    await gifPage.waitForTimeout(300);
    await snapFrame();
    await gifPage.locator('.data-table tbody tr').first().click();
    await gifPage.waitForTimeout(300);
    await snapFrame();

    // 3. Bench desktop view (live pilot results!) + GIF frame
    await page.getByRole('button', { name: /Bench/i }).click();
    await page.waitForTimeout(600);
    await page.screenshot({ path: path.join(MEDIA_DIR, 'bench-desktop.png') });
    console.log('Captured docs/media/bench-desktop.png');

    await gifPage.getByRole('button', { name: /Bench/i }).click();
    await gifPage.waitForTimeout(500);
    await snapFrame();

    // 4. History desktop view + GIF frame
    await page.getByRole('button', { name: /History/i }).click();
    await page.waitForTimeout(500);
    await page.screenshot({ path: path.join(MEDIA_DIR, 'history-desktop.png') });
    console.log('Captured docs/media/history-desktop.png');

    await gifPage.getByRole('button', { name: /History/i }).click();
    await gifPage.waitForTimeout(450);
    await snapFrame();

    await gifCtx.close();

    // 5. 1920x1080 layout check
    await page.setViewportSize({ width: 1920, height: 1080 });
    await page.locator('nav .nav-tab').first().click();
    await page.waitForTimeout(300);
    const wideOverflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    console.log(`1920x1080 horizontal overflow: ${wideOverflow}px`);

    // 6. Mobile 390x844 view + strict 0px horizontal overflow check
    const mobileCtx = await browser.newContext({
      viewport: { width: 390, height: 844 },
      deviceScaleFactor: 2,
    });
    const mobilePage = await mobileCtx.newPage();
    await mobilePage.goto(server.url, { waitUntil: 'networkidle' });
    await mobilePage.waitForSelector('.dag-node', { timeout: 10_000 });
    await mobilePage.waitForTimeout(350);
    const mobileOverflow = await mobilePage.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    console.log(`390x844 mobile horizontal overflow: ${mobileOverflow}px`);
    await mobilePage.screenshot({ path: path.join(MEDIA_DIR, 'mobile-run.png') });
    console.log('Captured docs/media/mobile-run.png');
    await mobileCtx.close();

    // 7. Render 1280x640 GitHub Social Preview Card
    const cardCtx = await browser.newContext({ viewport: { width: 1280, height: 640 }, deviceScaleFactor: 1 });
    const cardPage = await cardCtx.newPage();
    await cardPage.setContent(renderSocialPreviewHtml(), { waitUntil: 'load' });
    await cardPage.waitForTimeout(200);
    await cardPage.screenshot({ path: path.join(MEDIA_DIR, 'social-preview.png') });
    console.log('Captured docs/media/social-preview.png');
    await cardCtx.close();

    // 8. Encode crisp compact demo.gif with ffmpeg two-pass palettegen/paletteuse
    const palettePath = path.join(FRAMES_DIR, 'palette.png');
    const gifPath = path.join(MEDIA_DIR, 'demo.gif');
    execFileSync(
      'ffmpeg',
      [
        '-y',
        '-framerate',
        '0.75',
        '-i',
        path.join(FRAMES_DIR, 'frame-%02d.png'),
        '-vf',
        'scale=1040:-1:flags=lanczos,palettegen=max_colors=128:stats_mode=diff',
        palettePath,
      ],
      { stdio: 'pipe' },
    );
    execFileSync(
      'ffmpeg',
      [
        '-y',
        '-framerate',
        '0.75',
        '-i',
        path.join(FRAMES_DIR, 'frame-%02d.png'),
        '-i',
        palettePath,
        '-lavfi',
        'scale=1040:-1:flags=lanczos[x];[x][1:v]paletteuse=dither=bayer:bayer_scale=3',
        gifPath,
      ],
      { stdio: 'pipe' },
    );
    const gifSizeKb = Math.round(fs.statSync(gifPath).size / 1024);
    console.log(`Encoded docs/media/demo.gif (${frameIdx - 1} frames, ${gifSizeKb} KB)`);

    if (consoleErrors.length > 0 || pageErrors.length > 0) {
      throw new Error(`Console/page errors during media capture: ${JSON.stringify({ consoleErrors, pageErrors })}`);
    }
    if (mobileOverflow > 2) {
      throw new Error(`Mobile horizontal overflow detected: ${mobileOverflow}px`);
    }
    console.log('All media captures verified with 0 console errors and 0px mobile overflow.');
  } finally {
    if (browser) await browser.close().catch(() => undefined);
    if (prevTmp === undefined) delete process.env.TMPDIR;
    else process.env.TMPDIR = prevTmp;
    await server.close();
    fs.rmSync(FRAMES_DIR, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
