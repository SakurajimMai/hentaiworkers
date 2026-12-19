import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { build } from 'esbuild';
import { chromium } from 'playwright-core';
import postcss from 'postcss';
import tailwindcss from 'tailwindcss';
import sharp from 'sharp';

const repository = resolve(import.meta.dirname, '../..');
const artifacts = await mkdtemp(join(tmpdir(), 'html-ad-browser-'));
const bundle = await build({
  stdin: {
    contents: `import React from 'react';
      import { createRoot } from 'react-dom/client';
      import { flushSync } from 'react-dom';
      import { HtmlAd } from './components/html-ad';
      import { FeedAdCard } from './components/feed-ad-card';
      import { horizontalCarouselItemClass } from './components/horizontal-carousel-model';
      import { buildPreRollHtml, buildPauseAdBody } from './lib/client/player-ads';
      import { setPlayerHtmlAdsActive } from './lib/client/html-ad';
      const root = createRoot(document.getElementById('root'));
      let serial = 0;
      window.embeddedAds = 0;
      window.addEventListener('message', (event) => { if (event.data?.type === 'embedded-ready') window.embeddedAds += 1; });
      window.renderAd = (options) => {
        const { kind = 'reader', layout, ...props } = options;
        const player = kind === 'preRoll' || kind === 'pause';
        const body = player ? (kind === 'pause'
          ? buildPauseAdBody({ html: props.html, clickUrl: props.clickUrl, videoUrl: '', imageUrl: '', muted: true })
          : buildPreRollHtml({ html: props.html, clickUrl: props.clickUrl, imageUrl: '' })) : '';
        const ad = kind === 'feed' ? <FeedAdCard {...props} /> : <HtmlAd {...props} />;
        const poster = <div className="poster-frame aspect-[2/3]" style={{ background: '#d9d2c8' }} />;
        const inner = player
          ? <div style={{ width: '100%', height: 300 }} dangerouslySetInnerHTML={{ __html: body }} />
          : layout === 'grid'
            ? <div className="grid grid-cols-2 gap-x-3 gap-y-7">{poster}{ad}</div>
            : layout === 'rail'
              ? <div className="flex w-full gap-3"><div className={horizontalCarouselItemClass}>{poster}</div><div className={horizontalCarouselItemClass}>{ad}</div></div>
              : ad;
        flushSync(() => root.render(<main key={++serial} className={kind === 'reader' ? 'reader-ad reader-ad-banner' : ''}>
          <div id="ad-host" style={{ width: options.hostWidth || (kind === 'feed' ? 230 : '100%'), minWidth: 0 }}>
            {inner}
          </div></main>));
        if (player && options.active !== false) setPlayerHtmlAdsActive(document.getElementById('ad-host'), true);
      };
      window.activateAd = (active) => setPlayerHtmlAdsActive(document.getElementById('ad-host'), active);`,
    loader: 'jsx',
    resolveDir: repository,
  },
  bundle: true,
  write: false,
  format: 'iife',
  platform: 'browser',
  jsx: 'automatic',
  define: { 'process.env.NODE_ENV': '"production"' },
});
const css = await postcss([tailwindcss(join(repository, 'tailwind.config.js'))])
  .process(await readFile(join(repository, 'app/globals.css'), 'utf8'), { from: join(repository, 'app/globals.css') });
// Behaves like a 悬浮 alliance unit: a hidden <ins> that a script later pins to the viewport bottom
// (position:fixed; bottom:0) with an absolutely positioned 129px banner and a close button.
const FLOATING_CREATIVE = `<ins id="float-unit" style="display:none!important"></ins><script>setTimeout(function () {
  var unit = document.getElementById('float-unit');
  unit.style.cssText = 'display:block;width:100%;position:fixed;left:0;bottom:0;z-index:2147483647';
  unit.innerHTML = '<div style="width:100%;position:absolute;bottom:0"><div id="banner" style="height:129px;background:#147d72"></div>'
    + '<div id="close" style="position:absolute;right:6px;top:6px;width:20px;height:20px;background:#666">X</div></div>';
  document.getElementById('close').onclick = function () { unit.style.display = 'none'; };
}, 120);</script>`;
const requests = [];
const adReferers = [];
let origin;
let adOrigin;
const beacon = await sharp({ create: { width: 1, height: 1, channels: 3, background: '#fff' } }).png().toBuffer();
const runtime = await readFile(join(repository, 'mobile/android/app/src/main/assets/html-ad-runtime.js'), 'utf8');
const adScriptInvocation = `(function(){
      if (!window.atOptions) { window.atAdError = 'missing-options'; return; }
      if (location.protocol !== 'http:' && location.protocol !== 'https:') {
        window.atAdError = 'bad-protocol:' + location.protocol;
        return;
      }
      var iframe = document.createElement('iframe');
      iframe.id = 'at-creative';
      iframe.width = String(window.atOptions.width);
      iframe.height = String(window.atOptions.height);
      iframe.src = location.protocol + '//' + location.host + '/embedded';
      document.body.appendChild(iframe);
    })();`;
const adServer = createServer((request, response) => {
  if (!request.headers.referer) {
    response.writeHead(403, { 'Content-Type': 'text/plain' }).end('Forbidden: missing Referer');
    return;
  }
  adReferers.push(request.headers.referer);
  response.writeHead(200, { 'Content-Type': 'text/javascript' }).end(adScriptInvocation);
});
await new Promise((resolve) => adServer.listen(0, 'localhost', resolve));
adOrigin = `http://localhost:${adServer.address().port}`;
const server = createServer((request, response) => {
  requests.push(request.url);
  const path = request.url.split('?')[0];
  if (path === '/fixture.js') {
    response.writeHead(200, { 'Content-Type': 'text/javascript' }).end(bundle.outputFiles[0].text);
  } else if (path === '/dependency.js') {
    setTimeout(() => response.writeHead(200, { 'Content-Type': 'text/javascript' }).end('window.adDependency = 42;'), 80);
  } else if (path === '/async-ad.js') {
    const nested = `<script src="${origin}/dependency.js"></script><script>document.write('<div id="nested">'+window.adDependency+'</div>')</script>`;
    setTimeout(() => response.writeHead(200, { 'Content-Type': 'text/javascript' }).end(`document.write(${JSON.stringify(nested)});`), 150);
  } else if (path === '/embedded') {
    response.writeHead(200, { 'Content-Type': 'text/html' }).end('<p id="embedded">Embedded creative</p><script>top.postMessage({type:"embedded-ready"},"*")</script>');
  } else if (path === '/floating-ad') {
    const mid = new URL(request.url, origin).searchParams.get('mid') || 'ad';
    const config = JSON.stringify({ id: mid, width: 0, height: 0, clickUrl: '', fill: false, floating: true });
    response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(`<!DOCTYPE html><html><head>
<meta charset="utf-8"/><style>html,body{margin:0;padding:0;width:100%;height:100%;background:transparent;overflow:hidden}#hw-ad-content{display:flow-root;position:relative;transform-origin:top left;width:100%;height:100%;min-height:0}</style>
<script>window.__htmlAd=${config};${runtime}</script></head>
<body><div id="hw-ad-content">${FLOATING_CREATIVE}</div></body></html>`);
  } else if (path === '/alliance-ad') {
    const mid = new URL(request.url, origin).searchParams.get('mid') || 'ad';
    const config = JSON.stringify({ id: mid, width: 300, height: 250, clickUrl: '' });
    response.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8',
      'X-Frame-Options': 'SAMEORIGIN',
      'Referrer-Policy': 'strict-origin-when-cross-origin',
    }).end(`<!DOCTYPE html><html><head>
<meta charset="utf-8"/><style>html,body{margin:0;padding:0;background:transparent;overflow:hidden}#hw-ad-content{display:flow-root;position:relative;transform-origin:top left;width:300px;height:250px;overflow:hidden}iframe{border:0}</style>
<script>window.__htmlAd=${config};${runtime}</script></head>
<body><div id="hw-ad-content"><script>atOptions={key:'9c9bbcb732c26f0ecda060efffaf88a1',format:'iframe',height:250,width:300,params:{}};</script><script data-cfasync="false" src="${adOrigin}/22/9c9bbcb732c26f0ecda060efffaf88a1"></script></div></body></html>`);
  } else if (request.url.startsWith('/tick?')) {
    response.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'no-store' }).end(beacon);
  } else {
    response.writeHead(200, { 'Content-Type': 'text/html' }).end(`<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><style>${css.css}body{margin:0;padding:16px;background:#fff;color:#191919}#root{max-width:1200px;margin:auto}</style></head><body><div id="root"></div><script src="/fixture.js"></script></body></html>`);
  }
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
origin = `http://127.0.0.1:${server.address().port}`;
let browser;
try {
  browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome', headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
  const page = await browser.newPage();
  const errors = [];
  const sandboxWarnings = [];
  page.on('console', (message) => {
    if (message.text().includes('escape its sandboxing')) sandboxWarnings.push(message.text());
  });
  page.on('pageerror', (error) => { errors.push(error.message); console.error(error.message); });
  page.on('requestfailed', (request) => console.error('Request failed', request.url(), request.failure()?.errorText));
  await page.goto(origin);
  await page.waitForFunction(() => typeof window.renderAd === 'function');

  async function render(options) {
    await page.evaluate((value) => window.renderAd(value), options);
    await page.waitForFunction(() => document.querySelector('#ad-host iframe')?.contentWindow != null);
    const frame = await page.locator('#ad-host iframe').first().elementHandle().then((element) => element.contentFrame());
    await frame.waitForSelector('#hw-ad-content', { state: 'attached' });
    return frame;
  }
  async function heightIs(expected) {
    await page.waitForFunction((wanted) => Math.abs(document.querySelector('#ad-host iframe').getBoundingClientRect().height - wanted) < 2, expected);
  }

  for (const viewport of [{ width: 1440, height: 1000 }, { width: 390, height: 844 }]) {
    await page.setViewportSize(viewport);
    for (const [width, height] of [[320, 50], [320, 100], [300, 250], [728, 90], [970, 250], [300, 600]]) {
      const frame = await render({ width, height, html: `<div id="creative" style="width:${width}px;height:${height}px;background:#147d72;color:white;font:20px sans-serif;display:grid;place-items:center">${width} x ${height}</div>` });
      const bounds = await page.locator('#ad-host iframe').boundingBox();
      assert.ok(Math.abs(bounds.height - bounds.width * height / width) < 2, `${viewport.width}: ${width}x${height} keeps aspect ratio`);
      assert.ok(bounds.width <= width && bounds.height <= 600);
      const inner = await frame.evaluate(() => ({
        viewport: window.innerWidth,
        creative: document.getElementById('creative').getBoundingClientRect().width,
      }));
      assert.ok(Math.abs(inner.viewport - width) < 2, `${viewport.width}: iframe viewport stays ${width} so alliance units can fill`);
      assert.ok(Math.abs(inner.creative - width) < 2, 'creative keeps native pixels inside the frame');
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
      if (width === 970) await page.screenshot({ path: join(artifacts, `banner-${viewport.width}.png`) });
    }
  }

  {
    const narrowFrame = await render({
      hostWidth: 160,
      width: 300,
      height: 250,
      html: '<div id="creative" style="width:300px;height:250px;background:#147d72"></div>',
    });
    assert.equal(await narrowFrame.evaluate(() => window.innerWidth), 300, 'narrow slot still exposes a 300px alliance viewport');
    const narrow = await page.locator('#ad-host iframe').boundingBox();
    assert.ok(Math.abs(narrow.width - 160) < 3, 'outer iframe visually fits the 160px card column');
  }

  const nestedInline = `<div id="initial">inline</div><script src="${origin}/dependency.js"></script><script>document.write('<div id="parser-nested">'+window.adDependency+'</div>')</script>`;
  const inline = `<script>document.write(${JSON.stringify(nestedInline).replace(/</g, '\\u003c')});</script>`;
  let frame = await render({ html: inline });
  await frame.waitForFunction(() => document.getElementById('initial')?.textContent === 'inline' && document.getElementById('parser-nested')?.textContent === '42').catch(async (error) => {
    console.error(await frame.locator('body').innerHTML());
    throw error;
  });

  frame = await render({ html: `<script async src="${origin}/async-ad.js"></script><div id="retained">retained</div>` });
  await frame.waitForFunction(() => document.getElementById('nested')?.textContent === '42');
  assert.equal(await frame.locator('#retained').count(), 1, 'async document.write must not replace the document');
  assert.equal(await frame.evaluate(() => { try { return Boolean(parent.document.body); } catch { return false; } }), false, 'ad cannot access the parent document');

  frame = await render({ html: '<div id="creative" style="height:280px;background:#147d72"></div>' });
  await heightIs(280);
  await frame.evaluate(() => { document.getElementById('creative').style.height = '50px'; });
  await heightIs(50);
  const id = await frame.evaluate(() => window.__htmlAd.id);
  await page.evaluate((id) => window.postMessage({ type: 'hw-ad-size', id, h: 500 }, '*'), id);
  await page.waitForTimeout(100);
  await heightIs(50);
  await frame.evaluate(() => { document.getElementById('creative').style.height = '5000px'; });
  await heightIs(600);
  await frame.evaluate(() => { document.getElementById('creative').style.height = '32px'; });
  await heightIs(32);

  frame = await render({ width: 320, height: 100, html: `<iframe src="${origin}/embedded" width="320" height="100"></iframe>` });
  await page.waitForFunction(() => document.querySelector('#ad-host iframe')?.getBoundingClientRect().height === 100);
  await page.waitForFunction(() => window.embeddedAds > 0);
  const embeddedPixels = await sharp(await page.locator('#ad-host iframe').screenshot({ path: join(artifacts, 'embedded.png') }))
    .removeAlpha().raw().toBuffer();
  let darkPixels = 0;
  for (let offset = 0; offset < embeddedPixels.length; offset += 3) {
    if (embeddedPixels[offset] < 150 && embeddedPixels[offset + 1] < 150 && embeddedPixels[offset + 2] < 150) darkPixels += 1;
  }
  assert.ok(darkPixels > 30, 'nested document text is painted inside the banner');
  assert.ok(requests.includes('/embedded'));

  for (const kind of ['feed', 'preRoll', 'pause']) {
    frame = await render({ kind, width: 300, height: 250, html: `<script async src="${origin}/async-ad.js"></script>` });
    await frame.waitForFunction(() => document.getElementById('nested')?.textContent === '42');
    assert.ok((await page.locator('#ad-host iframe').boundingBox()).height > 0);
  }

  const embeddedBefore = await page.evaluate(() => window.embeddedAds);
  frame = await render({ width: 300, height: 250, html: '', documentSrc: '/alliance-ad' });
  await frame.waitForFunction(() => location.protocol === 'http:' && document.getElementById('at-creative'));
  assert.equal(await frame.evaluate(() => window.atAdError), undefined);
  assert.equal(await frame.evaluate(() => document.getElementById('at-creative')?.parentElement?.id), 'hw-ad-content');
  assert.deepEqual(adReferers, [`${origin}/`], 'cross-origin alliance script receives the site Referer header');
  assert.equal(
    await frame.evaluate(() => {
      localStorage.setItem('hw-ad-test', '1');
      const stored = localStorage.getItem('hw-ad-test');
      localStorage.removeItem('hw-ad-test');
      return stored;
    }),
    '1',
    'same-origin ad document allows storage access without SecurityError',
  );
  await page.waitForFunction((before) => window.embeddedAds > before, embeddedBefore);

  frame = await render({
    kind: 'feed',
    html: `<script>atOptions = { 'key': 'x', 'format': 'iframe', 'height': 250, 'width': 300, 'params': {} };</script><div id="creative" style="width:300px;height:250px;background:#147d72">inferred</div>`,
  });
  assert.equal(await frame.evaluate(() => window.innerWidth), 300, 'atOptions width is used when admin size is 自动');
  assert.ok((await page.locator('#ad-host iframe').boundingBox()).height > 80);

  frame = await render({
    kind: 'feed',
    html: '<div id="creative" style="width:100%;height:100%;background:#147d72">native</div>',
  });
  const nativeInner = await frame.evaluate(() => window.innerWidth);
  assert.ok(nativeInner >= 220 && nativeInner <= 240, `native card iframe follows the poster column, got ${nativeInner}`);
  const nativeBox = await page.locator('#ad-host iframe').boundingBox();
  assert.ok(Math.abs(nativeBox.height - nativeBox.width * 3 / 2) < 4, 'native card keeps the 2:3 poster ratio');

  for (const [sizedWidth, sizedHeight, explicit] of [[300, 250, true], [300, 600, true], [300, 250, false]]) {
    const creative = `<div id="creative" style="width:${sizedWidth}px;height:${sizedHeight}px;background:#147d72">sized-card</div>`;
    frame = await render({
      kind: 'feed',
      ...(explicit ? { width: sizedWidth, height: sizedHeight, html: creative } : {
        html: `<a href="https://ads.example/go"><img src="${origin}/tick?img" width="${sizedWidth}" height="${sizedHeight}" alt="" style="display:block"></a>`,
      }),
    });
    const sizedSlot = await page.locator('#ad-host .poster-frame').first().boundingBox();
    const sizedFrame = await page.locator('#ad-host iframe').boundingBox();
    const expectedScale = Math.min(230 / sizedWidth, sizedSlot.height / sizedHeight);
    assert.ok(Math.abs(sizedSlot.height - 230 * 3 / 2) < 4, `sized ${sizedWidth}x${sizedHeight} card keeps the 2:3 poster cell, got ${sizedSlot.height}`);
    assert.ok(Math.abs(sizedFrame.width - sizedWidth * expectedScale) < 4, `sized ${sizedWidth}x${sizedHeight} card fits its width, got ${sizedFrame.width}`);
    assert.ok(Math.abs(sizedFrame.height - sizedHeight * expectedScale) < 4, `sized ${sizedWidth}x${sizedHeight} card fits its height, got ${sizedFrame.height}`);
    assert.ok(sizedFrame.y >= sizedSlot.y - 1 && sizedFrame.y + sizedFrame.height <= sizedSlot.y + sizedSlot.height + 1, 'sized card creative is never cropped by the poster cell');
    assert.ok(Math.abs((sizedFrame.y - sizedSlot.y) - (sizedSlot.height - sizedFrame.height) / 2) < 4, 'sized card creative is centred in the cell');
    assert.equal(await frame.evaluate(() => window.innerWidth), sizedWidth, `sized card keeps a ${sizedWidth}px creative viewport`);
  }

  await page.setViewportSize({ width: 390, height: 844 });
  frame = await render({
    kind: 'feed',
    hostWidth: 160,
    html: '<div id="creative" style="width:100%;height:100%;background:#147d72">mobile-card</div>',
  });
  const mobileSlot = await page.locator('#ad-host .poster-frame, #ad-host .feed-ad-card').first().boundingBox();
  assert.ok(mobileSlot && mobileSlot.height > 220, `mobile feed card must keep poster height, got ${mobileSlot && mobileSlot.height}`);
  const mobileFrame = await page.locator('#ad-host iframe').boundingBox();
  assert.ok(mobileFrame && mobileFrame.height > 220, `mobile feed iframe must fill the card, got ${mobileFrame && mobileFrame.height}`);
  assert.equal(
    await frame.evaluate(() => document.getElementById('hw-ad-content').style.transform !== 'scale(0)'),
    true,
    'fluid feed cards must not collapse with scale(0)',
  );

  frame = await render({
    kind: 'feed',
    layout: 'grid',
    hostWidth: 358,
    html: '<div id="creative" style="width:100%;height:100%;background:#147d72">grid-card</div>',
  });
  const gridFrame = await page.locator('#ad-host iframe').boundingBox();
  assert.ok(gridFrame && gridFrame.height > 220, `catalog grid feed card must keep poster height, got ${gridFrame && gridFrame.height}`);
  assert.ok(gridFrame.width > 140 && gridFrame.width < 200, `catalog grid feed card must occupy one column, got ${gridFrame.width}`);

  frame = await render({
    kind: 'feed',
    layout: 'rail',
    hostWidth: 358,
    html: '<div id="creative" style="width:100%;height:100%;background:#147d72">rail-card</div>',
  });
  const railFrame = await page.locator('#ad-host iframe').boundingBox();
  assert.ok(railFrame && railFrame.height > 220, `homepage rail feed card must keep poster height, got ${railFrame && railFrame.height}`);
  assert.ok(railFrame.width > 140 && railFrame.width < 200, `homepage rail feed card must match a poster column, got ${railFrame.width}`);

  const heartbeat = `<div id="heartbeat">Ad creative</div><script>setInterval(function(){new Image().src='${origin}/tick?'+Date.now()},40)</script>`;
  for (const kind of ['preRoll', 'pause']) {
    const before = requests.filter((path) => path.startsWith('/tick')).length;
    await page.evaluate((options) => window.renderAd(options), { kind, html: heartbeat, active: false });
    await page.waitForTimeout(120);
    assert.equal(requests.filter((path) => path.startsWith('/tick')).length, before, 'hidden player HTML is not started');
    await page.evaluate(() => window.activateAd(true));
    await page.locator('#ad-host iframe').contentFrame().locator('#heartbeat').waitFor();
    await page.waitForTimeout(150);
    assert.ok(requests.filter((path) => path.startsWith('/tick')).length > before, 'shown HTML starts');
    await page.evaluate(() => window.activateAd(false));
    await page.locator('#ad-host iframe').contentFrame().locator('#heartbeat').waitFor({ state: 'detached' });
    await page.waitForTimeout(100);
    const after = requests.filter((path) => path.startsWith('/tick')).length;
    await page.waitForTimeout(150);
    assert.equal(requests.filter((path) => path.startsWith('/tick')).length, after, 'hidden or skipped HTML stops its scripts');
  }
  for (const clickUrl of [` ${origin}/landing `, ' /landing ']) {
    frame = await render({ kind: 'pause', html: '<div id="click" style="height:100px">Open advertiser</div>', clickUrl });
    const opened = page.waitForEvent('popup');
    await frame.locator('#click').click();
    const popup = await opened;
    await popup.waitForURL(`${origin}/landing`);
    await popup.close();
  }
  await page.setViewportSize({ width: 390, height: 844 });
  for (const floating of [{ html: FLOATING_CREATIVE }, { html: '', documentSrc: '/floating-ad' }]) {
    frame = await render({ ...floating, floating: true });
    await heightIs(129);
    const placed = await frame.evaluate(() => {
      const banner = document.getElementById('banner').getBoundingClientRect();
      return { top: banner.top, bottom: banner.bottom, viewport: innerHeight, transform: getComputedStyle(document.getElementById('hw-ad-content')).transform };
    });
    assert.equal(placed.transform, 'none', 'fixed units must anchor to the frame viewport, not a transformed box');
    assert.ok(placed.top >= -0.5 && placed.bottom <= placed.viewport + 0.5, `the floating banner is fully inside its frame: ${JSON.stringify(placed)}`);
    await frame.locator('#close').click();
    // Closed: the frame keeps a 1px visible rect so it can still render and report; it never collapses to 0.
    await page.waitForFunction(() => Math.round(document.querySelector('#ad-host iframe').getBoundingClientRect().height) === 1);
  }
  assert.deepEqual(errors, []);
  assert.deepEqual(sandboxWarnings, []);
  console.log(`HTML ads browser checks passed: desktop/mobile sizes, parser and async nested scripts, source isolation, resizing, embedded pixels, feed/player lifecycle, click URLs and floating units. Screenshots: ${artifacts}`);
} finally {
  if (browser) await browser.close();
  server.closeAllConnections();
  adServer.closeAllConnections();
  await Promise.all([
    new Promise((resolve) => server.close(resolve)),
    new Promise((resolve) => adServer.close(resolve)),
  ]);
}
