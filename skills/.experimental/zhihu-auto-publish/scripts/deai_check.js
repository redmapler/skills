'use strict';
const { fs, positional, makeLogger } = require('./_common');

const log = makeLogger('deai-check');

// AI 高频套话词库（按严重度分组）
const PHRASES_HEAVY = [
  '赋能', '抓手', '闭环', '颗粒度', '底层逻辑', '顶层设计', '降维打击', '护城河',
  '痛点击穿', '心智', '组合拳', '方法论', '对齐一下', '拉通', '沉淀', '反哺',
  '生态壁垒', '价值主张', '飞轮效应', '第二曲线'
];
const PHRASES_MEDIUM = [
  '在当今', '在这个时代', '随着.*的(快速|不断|日益)发展', '综上所述', '总而言之', '总之，',
  '值得注意的是', '不难发现', '显而易见', '毋庸置疑', '众所周知', '显而易见地',
  '首先.*其次.*最后', '第一，.*第二，.*第三，', '本文将', '本文旨在',
  '深入来看', '进一步来说', '从这个角度看，我们不难', '究其根本',
  '让我们一起', '希望对你有帮助', '共勉', '与君共勉'
];
const STRUCTURE_PATTERNS = [
  { re: /^(一、|二、|三、)/, msg: '「一、二、三、」式标题偏公文腔' },
  { re: /不是.*而是.*(而是|更是)/, msg: '「不是…而是…更是…」三段式排比是典型 AI 句式' },
  { re: /既.*又.*更.*/, msg: '「既…又…更…」三连排比' },
  { re: /——/, msg: '破折号插入语（AI 中文高频，建议改逗号或冒号）' }
];

function analyze(md) {
  const lines = md.split(/\r?\n/);
  const issues = [];
  let hits = 0;

  const scanLine = (re, line, i, weight, tag) => {
    const m = line.match(new RegExp(re, 'u'));
    if (m) {
      hits += weight;
      issues.push({ line: i + 1, tag, weight, text: line.trim().slice(0, 60) });
    }
  };

  lines.forEach((line, i) => {
    for (const p of PHRASES_HEAVY) scanLine(p, line, i, 3, 'AI高频词');
    for (const p of PHRASES_MEDIUM) scanLine(p, line, i, 2, '套话句式');
    for (const s of STRUCTURE_PATTERNS) scanLine(s.re.source, line, i, 1, s.msg);
  });
  // 每行同 tag 只记一次，避免一句话命中多个词刷屏
  const seen = new Set();
  const dedup = [];
  for (const it of issues) {
    const key = it.line + '|' + it.tag;
    if (!seen.has(key)) { seen.add(key); dedup.push(it); }
  }
  dedup.forEach(it => { it.weight = 1; });
  hits = dedup.reduce((a, b) => a + b.weight, 0);
  issues.length = 0;
  issues.push(...dedup);

  // 段落长度均匀性（AI 正文段落长度方差极低）
  const paras = md.split(/\n\s*\n/).map(p => p.trim()).filter(p => p && !p.startsWith('#') && !p.startsWith('![') && !p.startsWith('>'));
  const lens = paras.map(p => p.length);
  let uniform = false;
  if (lens.length >= 4) {
    const avg = lens.reduce((a, b) => a + b, 0) / lens.length;
    const variance = lens.reduce((a, b) => a + (b - avg) ** 2, 0) / lens.length;
    const cv = Math.sqrt(variance) / avg;
    if (cv < 0.25) { uniform = true; hits += 4; issues.push({ line: 0, tag: '段落长度过于均匀（变异系数 ' + cv.toFixed(2) + '），像 AI 生成的均匀节奏', weight: 4, text: '建议让段落长短错落，或插入一段短句/口语化过渡' }); }
  }

  // 正向信号（减分）
  const positives = [];
  const addPos = (re, msg) => { const n = (md.match(new RegExp(re, 'gu')) || []).length; if (n > 0) positives.push(msg + ' ×' + n); };
  addPos('\\d+(\\.\\d+)?[%万]', '具体数字/百分比');
  addPos('我(自己|当时|实测|踩过|试过|用过)', '第一人称真实经历');
  addPos('\\b\\d{4}[-年]\\d{1,2}', '具体日期');
  const posScore = Math.min(15, positives.length * 4);

  const bodyLen = md.replace(/[#>*`\-\n\s]/g, '').length;
  const density = bodyLen > 0 ? hits / Math.max(1, bodyLen / 1000) : 0;
  const score = Math.max(0, Math.min(100, Math.round(100 - density * 18 - 0 + posScore)));
  const verdict = score >= 75 ? 'PASS' : score >= 55 ? 'WARN' : 'FAIL';
  return { score, verdict, hits, issues, positives, bodyLen };
}

function main() {
  const file = positional()[0];
  if (!file || !fs.existsSync(file)) throw new Error('用法：node deai_check.js <文章.md> [--strict]');
  const md = fs.readFileSync(file, 'utf8');
  const r = analyze(md);
  log('AI 味评分：' + r.score + '/100（' + r.verdict + '）正文约 ' + r.bodyLen + ' 字，命中 ' + r.hits + ' 处');
  if (r.positives.length) log('人类信号：' + r.positives.join('；'));
  const byTag = {};
  for (const it of r.issues) (byTag[it.tag] = byTag[it.tag] || []).push(it);
  for (const [tag, list] of Object.entries(byTag)) {
    console.log('[' + tag + '] ' + list.length + ' 处');
    for (const it of list.slice(0, 8)) console.log('  L' + (it.line || '-') + ': ' + it.text);
  }
  if (r.verdict === 'FAIL' || (require('./_common').has('strict') && r.verdict !== 'PASS')) {
    console.error('[deai-check] 结论：AI 味过重，请先改写再发布（常见改法：删套话开头结尾、拆掉三连排比、加具体数字和亲历细节、让段落长短错落）');
    process.exitCode = 1;
  }
}

module.exports = { analyze };
if (require.main === module) main();
