'use strict';
const http = require('http');
const { fs, os, path, loadPlaywright, findChrome, arg, positional, makeLogger } = require('./_common');

const { chromium } = loadPlaywright();
const log = makeLogger('render-cover');
const TEMPLATE = path.join(__dirname, '..', 'assets', 'cover-template.html');
const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

async function main() {
  const args = positional();
  const bg = args.shift();
  const title = args.shift();
  const subtitle = args.shift();
  const output = args.shift();
  if (!bg || !title || !subtitle || !output) {
    throw new Error('用法：node render_cover.js <背景图.png> <中文标题> <中文副标题> <输出.png> [--kicker=...] [--badge=...]');
  }
  if (!fs.existsSync(bg)) throw new Error('背景图不存在：' + bg);
  const outPath = path.resolve(output);
  fs.mkdirSync(path.dirname(outPath), { recursive: true });

  let html = fs.readFileSync(TEMPLATE, 'utf8');
  const map = {
    BG: 'bg.png',
    TITLE: esc(title),
    SUBTITLE: esc(subtitle),
    KICKER: esc(arg('kicker', '从主题到发布 · 全流程自动化')),
    BADGE: esc(arg('badge', '教程 · 实战 · 可复用流水线'))
  };
  for (const k of Object.keys(map)) html = html.split('{{' + k + '}}').join(map[k]);

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'zhihu-cover-'));
  fs.copyFileSync(bg, path.join(tmp, 'bg.png'));
  fs.writeFileSync(path.join(tmp, 'cover-render.html'), html, 'utf8');
  const allowed = new Set(['bg.png', 'cover-render.html']);

  const server = http.createServer((req, res) => {
    const name = decodeURIComponent(req.url.split('?')[0]).replace(/^\//, '') || 'cover-render.html';
    const file = path.resolve(tmp, name);
    if (!allowed.has(name) || !fs.existsSync(file)) { res.writeHead(404); res.end(); return; }
    res.writeHead(200, { 'Content-Type': name.endsWith('.png') ? 'image/png' : 'text/html; charset=utf-8' });
    res.end(fs.readFileSync(file));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;

  let browser;
  try {
    const opts = { headless: true, args: ['--no-sandbox'] };
    const chrome = findChrome();
    if (chrome) opts.executablePath = chrome;
    try {
      browser = await chromium.launch(opts);
    } catch (e) {
      throw new Error('浏览器启动失败：' + e.message + '\n请确认已安装 Chrome（或设置 CHROME_PATH）。');
    }
    const page = await browser.newPage({ viewport: { width: 1200, height: 675 } });
    await page.goto('http://127.0.0.1:' + port + '/cover-render.html', { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => {
      const i = document.querySelector('.bg');
      return i && i.complete && i.naturalWidth > 0;
    }, null, { timeout: 15000 });
    await page.evaluate(() => {
      const title = document.querySelector('.title');
      const origTitleHeight = title.getBoundingClientRect().height;
      const below = ['.subtitle', '.badge', '.line'].map(s => ({ el: document.querySelector(s), top: parseFloat(getComputedStyle(document.querySelector(s)).top) }));
      const fit = (sel, max, min) => {
        const el = document.querySelector(sel);
        if (!el) return;
        const probe = document.createElement('span');
        probe.style.cssText = 'position:absolute;visibility:hidden;white-space:nowrap;font:' + getComputedStyle(el).font;
        probe.textContent = el.textContent;
        document.body.appendChild(probe);
        const width = probe.getBoundingClientRect().width;
        probe.remove();
        if (width > max) {
          const size = parseFloat(getComputedStyle(el).fontSize);
          el.style.fontSize = Math.max(min, Math.floor(size * max / width)) + 'px';
          if (size * max / width < min) { el.style.whiteSpace = 'normal'; el.style.width = max + 'px'; return true; }
        }
        return false;
      };
      const wrapped = fit('.title', 740, 44);
      fit('.subtitle', 740, 26);
      fit('.kicker', 740, 18);
      fit('.badge', 740, 16);
      const delta = title.getBoundingClientRect().height - origTitleHeight;
      if (wrapped || delta > 0) below.forEach(o => { o.el.style.top = (o.top + Math.max(delta, 0) + 24) + 'px'; });
    });
    await page.waitForTimeout(300);
    await page.screenshot({ path: outPath });
    log('封面已生成：' + outPath);
  } finally {
    if (browser) await browser.close().catch(() => {});
    server.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

if (require.main === module) main().catch(e => { console.error('[render-cover] 失败：' + (e && e.message ? e.message : e)); process.exitCode = 1; });
module.exports = { main };
