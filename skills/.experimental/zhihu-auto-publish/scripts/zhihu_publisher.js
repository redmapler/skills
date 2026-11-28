'use strict';
const { fs, os, path, loadPlaywright, findChrome, arg, has, positional, makeLogger } = require('./_common');

const { chromium } = loadPlaywright();
const log = makeLogger('zhihu-publisher');

const WORKSPACE = process.cwd();
const LEGACY_PROFILE = path.join(WORKSPACE, '.playwright-cli', 'zhihu-profile');
const DEFAULT_PROFILE = fs.existsSync(LEGACY_PROFILE)
  ? LEGACY_PROFILE
  : path.join(os.homedir(), '.workbuddy', 'zhihu-auto-publish', 'zhihu-profile');
const TMP = os.tmpdir();
const WRITE_URL = 'https://zhuanlan.zhihu.com/write';
const SIGNIN_URL = 'https://www.zhihu.com/signin';
const SIGNIN_RE = /signin|login/i;
const CAPTCHA_RE = /unhuman|captcha|geetest/i;
const TITLE_SEL = 'textarea[placeholder*="请输入标题"]';
const EDITOR_SEL = '[contenteditable="true"]';
const COVER_SEL = 'input.UploadPicture-input';
const COVER_IMG_SEL = 'img[alt="封面图"]';
const UPLOADED_IMG_RE = /zhimg\.com|zhihu\.com/;

// ---------- Markdown -> blocks ----------
function esc(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}
function inline(s) {
  return esc(s)
    .replace(/!\[([^\]]*)\]\(([^)\s]+)\)/g, '<img src="$2" alt="$1">')
    .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, '<a href="$2">$1</a>')
    .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
    .replace(/`([^`\n]+)`/g, '<code>$1</code>')
    .replace(/(^|[^*\w])\*([^*\n]+)\*(?!\*)/g, '$1<em>$2</em>');
}
const isBlockStart = l => /^(#{1,6}\s|>\s?|\s*([-*+]|\d+[.)])\s|```|^\s*(-{3,}|\*{3,})\s*$)/.test(l);

function collectList(lines, i, re, blocks, tag) {
  const items = [];
  while (i < lines.length && re.test(lines[i])) {
    let t = lines[i].replace(re, '').trim();
    i++;
    while (i < lines.length && /^\s{2,}\S/.test(lines[i]) && !re.test(lines[i]) && !isBlockStart(lines[i])) { t += ' ' + lines[i].trim(); i++; }
    items.push('<li>' + inline(t) + '</li>');
  }
  blocks.push({ type: 'html', html: '<' + tag + '>' + items.join('') + '</' + tag + '>' });
  return i;
}

function splitBlockImages(html, baseDir, warnings) {
  const segs = [];
  const parts = html.split(/<img\s+src="([^"]+)"\s+alt="([^"]*)">/g);
  // 若块本身是单一 <p> 包裹的段落，先把外层剥掉，按段内片段重组，避免嵌套 <p><p>
  let inner = html;
  let isPlainPara = false;
  const wrap = html.match(/^<p>([\s\S]*)<\/p>$/);
  if (wrap && !/^<(h\d|ul|ol|blockquote|pre|hr)/.test(wrap[1])) { inner = wrap[1]; isPlainPara = true; }
  const frags = inner.split(/<img\s+src="([^"]+)"\s+alt="([^"]*)">/g);
  for (let i = 0; i < frags.length; i += 3) {
    const text = (frags[i] || '').replace(/(^<br>|<br>$)/g, '').trim();
    const src = frags[i + 1];
    const alt = frags[i + 2];
    if (text) {
      segs.push(/^<(h\d|ul|ol|blockquote|pre|hr)/.test(text) ? { type: 'html', html: text } : { type: 'html', html: '<p>' + text + '</p>' });
    }
    if (src !== undefined) {
      if (/^(https?:|data:)/i.test(src)) {
        warnings.push('忽略外链/data 图片（知乎转存易显示“上传失败”，建议本地生成后以 ![alt](相对路径) 引用）：' + src.slice(0, 80));
      } else {
        segs.push({ type: 'image', path: path.resolve(baseDir, decodeURIComponent(src)), alt: alt || '' });
      }
    }
  }
  return segs;
}

function mdToBlocks(md, baseDir, warnings) {
  const blocks = [];
  const lines = md.split(/\r?\n/);
  let i = 0;
  while (i < lines.length) {
    const l = lines[i];
    if (!l.trim()) { i++; continue; }
    const fence = l.match(/^```(\w*)\s*$/);
    if (fence) {
      const buf = [];
      i++;
      while (i < lines.length && !/^```\s*$/.test(lines[i])) { buf.push(lines[i]); i++; }
      i++;
      blocks.push({ type: 'html', html: '<pre><code>' + esc(buf.join('\n')) + '</code></pre>' });
      continue;
    }
    const h = l.match(/^(#{1,6})\s+(.*)$/);
    if (h) { const lv = Math.min(4, Math.max(2, h[1].length)); blocks.push({ type: 'html', html: '<h' + lv + '>' + inline(h[2]) + '</h' + lv + '>' }); i++; continue; }
    if (/^\s*(-{3,}|\*{3,})\s*$/.test(l)) { blocks.push({ type: 'html', html: '<hr>' }); i++; continue; }
    if (/^>\s?/.test(l)) {
      const buf = [];
      while (i < lines.length && /^>\s?/.test(lines[i])) { buf.push(lines[i].replace(/^>\s?/, '').trim()); i++; }
      blocks.push({ type: 'html', html: '<blockquote>' + inline(buf.join(' ').trim()) + '</blockquote>' });
      continue;
    }
    if (/^\s*[-*+]\s+/.test(l)) { i = collectList(lines, i, /^\s*[-*+]\s+/, blocks, 'ul'); continue; }
    if (/^\s*\d+[.)]\s+/.test(l)) { i = collectList(lines, i, /^\s*\d+[.)]\s+/, blocks, 'ol'); continue; }
    const buf = [l.trim()];
    i++;
    while (i < lines.length && lines[i].trim() && !isBlockStart(lines[i])) { buf.push(lines[i].trim()); i++; }
    blocks.push({ type: 'html', html: '<p>' + buf.map(inline).join('<br>') + '</p>' });
  }
  const segs = [];
  for (const b of blocks) {
    if (b.type === 'image') { segs.push(b); continue; }
    segs.push(...splitBlockImages(b.html, baseDir, warnings));
  }
  return segs;
}
function mdToHtml(md) {
  return mdToBlocks(md, '', []).filter(b => b.type === 'html').map(b => b.html).join('');
}
function parseArticle(file) {
  const warnings = [];
  const md = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
  const lines = md.split(/\r?\n/);
  let head = -1;
  let inFence = false;
  lines.forEach((l, idx) => {
    if (/^```/.test(l)) inFence = !inFence;
    else if (!inFence && /^#\s+/.test(l) && head < 0) head = idx;
  });
  const title = head >= 0 ? lines[head].replace(/^#\s*/, '').trim() : path.basename(file, path.extname(file));
  const body = (head >= 0 ? lines.slice(head + 1) : lines).join('\n').trim();
  const blocks = mdToBlocks(body, path.dirname(path.resolve(file)), warnings);
  const html = blocks.filter(b => b.type === 'html').map(b => b.html).join('');
  return { title, body, html, blocks, warnings };
}
const RAW_MD_RE = /^#{1,6}\s|\*\*|\[([^\]]+)\]\([^)]+\)|^!\[|^\s*>\s|^\s*\d+[.)]\s|`/m;

// ---------- Browser ----------
async function launch(profile) {
  const opts = {
    headless: false,
    viewport: { width: 1440, height: 900 },
    args: ['--no-sandbox', '--disable-blink-features=AutomationControlled']
  };
  const chrome = findChrome();
  if (chrome) opts.executablePath = chrome;
  else log('未找到 Google Chrome（可设置 CHROME_PATH），尝试使用 Playwright 自带 Chromium');
  try {
    return await chromium.launchPersistentContext(profile, opts);
  } catch (e) {
    throw new Error('浏览器启动失败：' + e.message + '\n请确认已安装 Chrome（或设置 CHROME_PATH），并且该配置目录没有被另一个 Chrome 进程占用。');
  }
}

async function detectCaptcha(page) {
  const urls = page.frames().map(f => f.url()).join(' ');
  if (CAPTCHA_RE.test(urls)) return true;
  try { return await page.locator('.Captcha, .GeetestCaptcha, iframe[src*="unhuman"]').count() > 0; } catch (e) { return false; }
}
async function pageState(page) {
  if (await detectCaptcha(page)) return 'captcha';
  if (SIGNIN_RE.test(page.url())) return 'signin';
  if (await page.locator(TITLE_SEL).count() > 0) return 'editor';
  if (await page.locator('.Qrcode-qrcode, .QRCode, [class*="SignFlow"]').count() > 0) return 'signin';
  return 'unknown';
}
async function openWrite(page) {
  await page.goto(WRITE_URL, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(3000);
  return pageState(page);
}
async function snap(page, name) {
  const file = path.join(TMP, name);
  try { await page.screenshot({ path: file }); return file; } catch (e) { return '(截图失败：' + e.message + ')'; }
}

function warnIfProfileNotIgnored(profile) {
  const gitRoot = path.join(WORKSPACE, '.git');
  if (!fs.existsSync(gitRoot) || !profile.startsWith(WORKSPACE)) return;
  let ignored = false;
  try { ignored = /zhihu-profile|zhihu-state|\.playwright-cli/.test(fs.readFileSync(path.join(WORKSPACE, '.gitignore'), 'utf8')); } catch (e) { ignored = false; }
  if (!ignored) log('警告：登录态目录位于 git 仓库内且未被 .gitignore 忽略，请添加忽略规则以免 cookie 泄露：' + path.relative(WORKSPACE, profile));
}

async function saveState(ctx, profile) {
  const state = path.join(profile, 'zhihu-state.json');
  fs.mkdirSync(profile, { recursive: true });
  try { await ctx.storageState({ path: state }); log('登录态已保存：' + state); } catch (e) { log('登录态备份失败（不影响本次运行）：' + e.message); }
}

async function waitForLogin(ctx, page, profile) {
  await page.goto(SIGNIN_URL, { waitUntil: 'domcontentloaded' });
  const hasQr = await page.waitForSelector('.Qrcode-qrcode, .Qrcode-img, .QRCode', { timeout: 15000 }).then(() => true).catch(() => false);
  const shot = await snap(page, 'zhihu-login-qr.png');
  log('检测到未登录，二维码截图：' + shot + (hasQr ? '' : '（未检测到二维码元素，截图可能不含二维码）'));
  const sec = Number(arg('login-timeout', '900'));
  const waitMs = Number.isFinite(sec) ? Math.max(5, sec) * 1000 : 900000;
  log('请用知乎 App 扫码，等待登录（最长 ' + Math.round(waitMs / 1000) + ' 秒）');
  for (let i = 0; i < Math.ceil(waitMs / 5000); i++) {
    await page.waitForTimeout(5000);
    if (await detectCaptcha(page)) {
      log('检测到验证码/风控页面，已停止，不会尝试绕过。截图：' + await snap(page, 'zhihu-captcha.png'));
      return false;
    }
    if (SIGNIN_RE.test(page.url())) continue;
    await page.goto(WRITE_URL, { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(3000);
    const st = await pageState(page);
    if (st === 'editor') { log('登录成功'); await saveState(ctx, profile); return true; }
    if (st === 'captcha') { log('登录后触发验证码，已停止。截图：' + await snap(page, 'zhihu-captcha.png')); return false; }
    log('已离开登录页但未进入编辑器（状态：' + st + '），继续等待…');
    await page.goto(SIGNIN_URL, { waitUntil: 'domcontentloaded' });
  }
  log('等待超时，二维码可能已过期，请重新运行 login');
  return false;
}

async function doLogin(profile) {
  warnIfProfileNotIgnored(profile);
  const ctx = await launch(profile);
  let ok = false;
  try {
    const page = ctx.pages()[0] || (await ctx.newPage());
    ok = await waitForLogin(ctx, page, profile);
  } finally { await ctx.close().catch(() => {}); }
  if (!ok) process.exitCode = 1;
}

async function doCheck(profile) {
  const ctx = await launch(profile);
  try {
    const page = ctx.pages()[0] || (await ctx.newPage());
    const st = await openWrite(page);
    log(st === 'editor' ? 'LOGIN=YES' : 'LOGIN=NO（状态：' + st + '）');
    if (st !== 'editor') process.exitCode = 1;
  } finally { await ctx.close().catch(() => {}); }
}

async function pasteHtml(page, h) {
  await page.evaluate((x) => {
    const el = document.querySelector('[contenteditable="true"]');
    el.focus();
    const dt = new DataTransfer();
    dt.setData('text/html', x);
    dt.setData('text/plain', x.replace(/<[^>]+>/g, ''));
    el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
  }, h);
}

async function pasteImageFile(page, filePath) {
  const b64 = fs.readFileSync(filePath).toString('base64');
  await page.evaluate((b) => {
    const bin = atob(b);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const el = document.querySelector('[contenteditable="true"]');
    el.focus();
    const dt = new DataTransfer();
    dt.items.add(new File([bytes], 'fig.png', { type: 'image/png' }));
    el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
  }, b64);
}

async function waitForEditorImages(page, minCount) {
  const ok = await page.waitForFunction((min) => {
    const e = document.querySelector('[contenteditable="true"]');
    if (!e) return false;
    const imgs = [...e.querySelectorAll('img')];
    return imgs.length >= min && imgs.every(i => /zhimg\.com|zhihu\.com|blob:https/.test(i.src) && i.complete && i.naturalWidth > 0);
  }, minCount, { timeout: 60000 }).then(() => true).catch(() => false);
  if (!ok) throw new Error('插图上传超时或未转存成功（期望至少 ' + minCount + ' 张）。截图：' + await snap(page, 'zhihu-img-upload-fail.png'));
}

async function fillArticle(page, article, cover) {
  await page.locator(TITLE_SEL).fill(article.title);
  const ed = page.locator(EDITOR_SEL).first();
  await ed.click();
  await page.keyboard.press('Control+A');
  await page.keyboard.press('Backspace');
  await page.waitForTimeout(400);

  let imgCount = 0;
  for (const seg of article.blocks) {
    if (seg.type === 'image') {
      if (!fs.existsSync(seg.path)) throw new Error('插图文件不存在：' + seg.path + '（已停止，不会缺图发布）');
      await pasteImageFile(page, seg.path);
      imgCount++;
      await waitForEditorImages(page, imgCount);
      log('插图已上传并转存（' + imgCount + '/' + article.nImages + '）：' + seg.path);
    } else if (seg.html && seg.html.trim()) {
      await pasteHtml(page, seg.html);
    }
    await page.waitForTimeout(600);
  }
  await page.locator(TITLE_SEL).click();

  if (cover) {
    await page.locator(COVER_SEL).setInputFiles(cover);
    const ok = await page.waitForSelector(COVER_IMG_SEL, { timeout: 30000 }).then(() => true).catch(() => false);
    if (!ok) throw new Error('封面上传超时，已停止');
    log('封面已上传：' + cover);
  }
}

async function precheck(page) {
  const publishBtn = page.locator('button', { hasText: /^\s*发布\s*$/ });
  const count = await publishBtn.count();
  const p = await page.evaluate(({ sel, titleSel, coverSel, rawSource }) => {
    const e = document.querySelector(sel);
    const text = e ? e.innerText : '';
    const titleEl = document.querySelector(titleSel);
    return {
      title: titleEl ? titleEl.value : '',
      bodyLen: text.length,
      h2: e ? e.querySelectorAll('h2').length : 0,
      rawMarkdown: new RegExp(rawSource, 'm').test(text),
      cover: !!document.querySelector(coverSel),
      imgs: e ? [...e.querySelectorAll('img')].map(i => i.src.slice(0, 70)) : []
    };
  }, { sel: EDITOR_SEL, titleSel: TITLE_SEL, coverSel: COVER_IMG_SEL, rawSource: RAW_MD_RE.source });
  p.imgCount = p.imgs.length;
  p.imgsUploaded = p.imgs.length > 0 && p.imgs.every(s => UPLOADED_IMG_RE.test(s) || s.startsWith('blob:https://zhuanlan'));
  p.publishBtnCount = count;
  p.publishDisabled = count === 0 ? true : await publishBtn.last().isDisabled();
  return p;
}

async function verifyArticle(ctx, url, title) {
  const page = await ctx.newPage();
  try {
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(3000);
    const r = await page.evaluate(() => ({
      h1: (document.querySelector('h1') ? document.querySelector('h1').innerText : '').trim(),
      bodyLen: (document.querySelector('.Post-RichText, article') || document.body).innerText.length,
      hasImg: !!document.querySelector('.Post-RichText img, article img')
    }));
    const ok = r.h1.includes(title.trim()) && r.bodyLen > 500;
    log((ok ? 'VERIFY_OK ' : 'VERIFY_WARN ') + JSON.stringify(r));
    return ok;
  } finally { await page.close().catch(() => {}); }
}

async function doPublish(profile) {
  const pos = positional();
  pos.shift();
  const articlePath = pos.shift();
  const cover = pos.shift();
  if (!articlePath) throw new Error('用法：node zhihu_publisher.js publish <文章.md> [封面.png] [--yes]');
  if (!fs.existsSync(articlePath)) throw new Error('文章不存在：' + articlePath);
  if (cover && !fs.existsSync(cover)) throw new Error('封面文件不存在：' + cover + '（已停止，不会无封面发布）');
  const article = parseArticle(articlePath);
  article.nImages = article.blocks.filter(b => b.type === 'image').length;
  for (const seg of article.blocks) {
    if (seg.type === 'image' && !fs.existsSync(seg.path)) throw new Error('插图文件不存在：' + seg.path + '（已停止）');
  }
  for (const w of article.warnings) log('警告：' + w);
  log('标题：' + article.title);
  log('正文长度：' + article.body.length + (article.nImages ? '，插图 ' + article.nImages + ' 张' : ''));

  warnIfProfileNotIgnored(profile);
  const ctx = await launch(profile);
  try {
    const page = ctx.pages()[0] || (await ctx.newPage());
    let st = await openWrite(page);
    if (st === 'signin') {
      const ok = await waitForLogin(ctx, page, profile);
      if (!ok) throw new Error('未登录且扫码未完成，未填写或发布任何内容');
      st = await openWrite(page);
    }
    if (st !== 'editor') throw new Error('页面状态异常：' + st + '（可能触发验证或知乎改版），已停止。截图：' + await snap(page, 'zhihu-unknown-state.png'));

    await fillArticle(page, article, cover);
    const pre = await precheck(page);
    log('预检：' + JSON.stringify(pre));
    log('发布前截图：' + await snap(page, 'zhihu-prepublish.png'));

    const problems = [];
    if (pre.title !== article.title) problems.push('标题不一致');
    if (pre.rawMarkdown) problems.push('正文残留 Markdown 标记');
    if (pre.bodyLen < 500) problems.push('正文过短');
    if (cover && !pre.cover) problems.push('封面未上传');
    if (pre.imgCount < article.nImages) problems.push('插图数量不足（编辑器 ' + pre.imgCount + ' / 期望 ' + article.nImages + '）');
    if (article.nImages > 0 && !pre.imgsUploaded) problems.push('存在未转存到知乎图床的图片');
    if (pre.publishBtnCount === 0 || pre.publishDisabled) problems.push('发布按钮不可用');
    if (problems.length) throw new Error('预检未通过（' + problems.join('、') + '），已停止，未点击发布');

    if (!has('yes')) { log('DRY RUN：内容、插图与封面已填好，未点击发布。加 --yes 才会真正发布。'); return; }

    await page.locator('button', { hasText: /^\s*发布\s*$/ }).last().click();
    log('已点击发布，等待页面跳转…');
    await page.waitForURL(/\/p\/\d+/, { timeout: 30000 }).catch(() => {});
    await page.waitForTimeout(2000);
    const url = page.url();
    const finalShot = await snap(page, 'zhihu-published.png');
    if (/\/p\/\d+/.test(url) && !/\/edit/.test(url)) {
      log('ARTICLE_URL=' + url);
      await verifyArticle(ctx, url, article.title);
    } else {
      log('发布状态需人工确认，页面 URL：' + url + '，截图：' + finalShot);
      process.exitCode = 2;
    }
  } finally { await ctx.close().catch(() => {}); }
}

async function main() {
  const profile = arg('profile', DEFAULT_PROFILE);
  const cmd = positional()[0];
  if (cmd === 'login') await doLogin(profile);
  else if (cmd === 'check') await doCheck(profile);
  else if (cmd === 'publish') await doPublish(profile);
  else {
    console.log('用法：');
    console.log('  检查登录态：node zhihu_publisher.js check          # 输出 LOGIN=YES/NO，未登录退出码为 1');
    console.log('  登录（仅首次或登录失效）：node zhihu_publisher.js login');
    console.log('  试填不发布：node zhihu_publisher.js publish 文章.md 封面.png');
    console.log('  真正发布：  node zhihu_publisher.js publish 文章.md 封面.png --yes');
    console.log('  插图：正文中用 ![说明](相对路径/fig1.png) 标记位置，发布时自动上传转存');
    console.log('  可选参数：--profile=登录态目录  --login-timeout=扫码等待秒数(默认900)');
    console.log('  环境变量：CHROME_PATH=浏览器路径  PLAYWRIGHT_CORE_PATH=playwright-core 模块目录');
  }
}

module.exports = { mdToHtml, mdToBlocks, parseArticle, inline };
if (require.main === module) main().catch(e => { console.error('[zhihu-publisher] 失败：' + (e && e.message ? e.message : e)); process.exitCode = 1; });
