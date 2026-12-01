// 本地参考知识目录：索引、增量缓存（含 PDF 提取）、BM25 + 中英文检索、只读文件预览。
// 零第三方依赖，全部使用 Node 内置模块；PDF 提取优先使用系统 pdftotext 并缓存到数据目录 _index/。
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const IGNORE_DIRS = new Set([
  '.git', 'node_modules', '.venv', 'venv', '__pycache__', 'dist', 'build',
  '.next', '.nuxt', '.cache', 'target', '.idea', '.vscode', '_deleted',
  '_index', '_node', '.opencode', 'coverage', '.tox', '.mypy_cache',
]);

const TEXT_EXTS = new Set([
  '.md', '.markdown', '.mdx', '.txt', '.rst', '.org', '.tex', '.csv', '.tsv',
  '.json', '.jsonc', '.yaml', '.yml', '.toml', '.ini', '.conf', '.cfg', '.xml',
  '.html', '.htm', '.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx', '.py', '.go',
  '.rs', '.c', '.h', '.cc', '.cpp', '.hpp', '.java', '.kt', '.scala', '.rb',
  '.php', '.sh', '.bash', '.zsh', '.fish', '.sql', '.css', '.scss', '.less',
  '.vue', '.svelte', '.swift', '.lua', '.r', '.jl', '.ex', '.exs', '.zig',
  '.proto', '.graphql', '.dockerfile', '.makefile',
]);

const MAX_TEXT_BYTES = 1024 * 1024;       // 单份文本/代码文件最大索引 1MB
const MAX_PDF_BYTES = 25 * 1024 * 1024;   // 单份 PDF 最大 25MB
const MAX_PDF_CHARS = 300_000;            // 单份 PDF 最多保留 30 万字
const MAX_FILES_PER_DIR = 2000;           // 每个目录最多扫描 2000 份文件
const MAX_PREVIEW_TEXT = 256 * 1024;
const MAX_PREVIEW_PDF = 160_000;
const WALK_TTL_MS = 10_000;

let hasPdfToTextCache = null;
function hasPdfToText() {
  if (hasPdfToTextCache !== null) return hasPdfToTextCache;
  try {
    execFileSync('pdftotext', ['-v'], { stdio: 'ignore', timeout: 3000 });
    hasPdfToTextCache = true;
  } catch {
    hasPdfToTextCache = false;
  }
  return hasPdfToTextCache;
}

export function expandHome(raw) {
  const s = String(raw ?? '').trim();
  if (!s) return '';
  if (s === '~') return os.homedir();
  if (s.startsWith('~/') || s.startsWith('~\\')) return path.join(os.homedir(), s.slice(2));
  return path.resolve(s);
}

export function normalizeDirs(list) {
  if (!Array.isArray(list)) return [];
  const seen = new Set();
  const out = [];
  for (const raw of list) {
    const p = expandHome(raw);
    if (!p || seen.has(p)) continue;
    seen.add(p);
    out.push(p);
  }
  return out;
}

export function collectKnowledgeDirs({ globalDirs = [], topicDirs = [] } = {}) {
  const seen = new Set();
  const out = [];
  // 项目专属目录优先，权重更高
  for (const d of normalizeDirs(topicDirs)) {
    if (!seen.has(d)) { seen.add(d); out.push({ dir: d, scope: 'project' }); }
  }
  for (const d of normalizeDirs(globalDirs)) {
    if (!seen.has(d)) { seen.add(d); out.push({ dir: d, scope: 'global' }); }
  }
  return out;
}

// 缓存：目录扫描结果 + 单文件解析切片结果（按 path:mtime:size 复用）
const dirWalkCache = new Map();
const docChunkCache = new Map();

export function invalidateIndex() {
  dirWalkCache.clear();
  docChunkCache.clear();
}

function isSupportedFile(name) {
  const lower = name.toLowerCase();
  const ext = path.extname(lower);
  if (ext === '.pdf') return 'pdf';
  if (TEXT_EXTS.has(ext)) return 'text';
  if (lower === 'readme' || lower === 'makefile' || lower === 'dockerfile') return 'text';
  return '';
}

function walkDirFiles(rootDir, force = false) {
  const now = Date.now();
  const cached = dirWalkCache.get(rootDir);
  if (!force && cached && now - cached.at < WALK_TTL_MS) return cached.files;

  let rootStat;
  try { rootStat = fs.statSync(rootDir); } catch {
    dirWalkCache.set(rootDir, { at: now, files: null });
    return null;
  }

  const files = [];
  if (rootStat.isFile()) {
    const kind = isSupportedFile(path.basename(rootDir));
    if (kind) {
      files.push({
        path: rootDir,
        rel: path.basename(rootDir),
        kind,
        ext: path.extname(rootDir).toLowerCase(),
        size: rootStat.size,
        mtimeMs: rootStat.mtimeMs,
      });
    }
    dirWalkCache.set(rootDir, { at: now, files });
    return files;
  }
  if (!rootStat.isDirectory()) {
    dirWalkCache.set(rootDir, { at: now, files: null });
    return null;
  }

  const stack = [{ abs: rootDir, rel: '' }];
  while (stack.length && files.length < MAX_FILES_PER_DIR) {
    const cur = stack.pop();
    let entries;
    try { entries = fs.readdirSync(cur.abs, { withFileTypes: true }); } catch { continue; }
    for (const e of entries) {
      if (files.length >= MAX_FILES_PER_DIR) break;
      if (e.name.startsWith('.')) continue;
      if (e.isDirectory()) {
        if (IGNORE_DIRS.has(e.name)) continue;
        stack.push({ abs: path.join(cur.abs, e.name), rel: cur.rel ? `${cur.rel}/${e.name}` : e.name });
        continue;
      }
      if (!e.isFile()) continue;
      const kind = isSupportedFile(e.name);
      if (!kind) continue;
      const abs = path.join(cur.abs, e.name);
      let st;
      try { st = fs.statSync(abs); } catch { continue; }
      if (kind === 'text' && st.size > MAX_TEXT_BYTES) continue;
      if (kind === 'pdf' && st.size > MAX_PDF_BYTES) continue;
      if (st.size === 0) continue;
      files.push({
        path: abs,
        rel: cur.rel ? `${cur.rel}/${e.name}` : e.name,
        kind,
        ext: path.extname(e.name).toLowerCase(),
        size: st.size,
        mtimeMs: st.mtimeMs,
      });
    }
  }
  dirWalkCache.set(rootDir, { at: now, files });
  return files;
}

export function getDirStats(dirs, force = false) {
  return normalizeDirs(dirs).map((dir) => {
    const files = walkDirFiles(dir, force);
    if (!files) return { dir, exists: false, fileCount: 0, pdfCount: 0 };
    let pdfCount = 0;
    for (const f of files) if (f.kind === 'pdf') pdfCount++;
    return { dir, exists: true, fileCount: files.length, pdfCount };
  });
}

function pdfCacheFile(root, absPath) {
  const hash = crypto.createHash('sha256').update(absPath).digest('hex').slice(0, 20);
  return path.join(root, '_index', 'pdf', `${hash}.json`);
}

function readPdfText(absPath, mtimeMs, size, root) {
  const cf = root ? pdfCacheFile(root, absPath) : '';
  if (cf) {
    try {
      const cached = JSON.parse(fs.readFileSync(cf, 'utf8'));
      if (cached && cached.path === absPath && cached.mtimeMs === mtimeMs && cached.size === size && typeof cached.text === 'string') {
        return cached.text;
      }
    } catch { /* 缓存未命中 */ }
  }
  if (!hasPdfToText()) return '';
  let text = '';
  try {
    text = execFileSync('pdftotext', ['-enc', 'UTF-8', absPath, '-'], {
      encoding: 'utf8',
      maxBuffer: 8 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 12_000,
    });
  } catch {
    return '';
  }
  text = text.replace(/\r\n/g, '\n').replace(/\u0000/g, '').trim();
  if (text.length > MAX_PDF_CHARS) text = text.slice(0, MAX_PDF_CHARS);
  if (cf) {
    try {
      fs.mkdirSync(path.dirname(cf), { recursive: true });
      fs.writeFileSync(cf, JSON.stringify({ path: absPath, mtimeMs, size, text }), 'utf8');
    } catch { /* 写缓存失败不影响使用 */ }
  }
  return text;
}

function readIndexableText(file, root) {
  if (file.kind === 'pdf') return readPdfText(file.path, file.mtimeMs, file.size, root);
  try {
    const buf = fs.readFileSync(file.path);
    const probeLen = Math.min(buf.length, 4096);
    for (let i = 0; i < probeLen; i++) if (buf[i] === 0) return ''; // 二进制文件跳过
    return buf.toString('utf8').replace(/\r\n/g, '\n');
  } catch {
    return '';
  }
}

// 中英混合分词：英文/代码词 + 中文单字与双字词（2-gram），零依赖且中文召回精准
const STOPWORDS = new Set([
  'the', 'and', 'for', 'with', 'that', 'this', 'from', 'are', 'was', 'were',
  'have', 'has', 'had', 'not', 'but', 'can', 'will', 'into', 'about', 'what',
  'how', 'why', 'when', 'where', 'which', 'who', 'use', 'using', 'used',
  '什么', '怎么', '如何', '为什么', '一下', '一个', '一些', '这个', '那个',
  '可以', '能够', '以及', '或者', '还是', '里面', '其中', '关于', '请帮',
  '帮我', '解释', '介绍', '一下', '请问', '意思', '区别', '原理',
]);

export function tokenize(text) {
  const s = String(text ?? '').toLowerCase();
  const tokens = [];
  // ASCII / 标识符词
  for (const m of s.matchAll(/[a-z0-9][a-z0-9_+#.-]{1,40}/g)) {
    const w = m[0].replace(/^[._-]+|[._-]+$/g, '');
    if (w.length >= 2 && !STOPWORDS.has(w)) tokens.push(w);
  }
  // 连续汉字片段 → 2-gram（主） + 单字（辅助短词召回）
  for (const m of s.matchAll(/[\u4e00-\u9fff]+/g)) {
    const run = m[0];
    if (run.length === 1) {
      tokens.push(run);
      continue;
    }
    for (let i = 0; i < run.length - 1; i++) {
      const bg = run.slice(i, i + 2);
      if (!STOPWORDS.has(bg)) tokens.push(bg);
    }
    // 较短词也加入单字，提升专名/单字术语匹配（如 栈、堆、锁、树、图）
    if (run.length <= 12) {
      for (let i = 0; i < run.length; i++) tokens.push(run[i]);
    }
  }
  return tokens;
}

function buildTf(tokens) {
  const tf = new Map();
  for (const t of tokens) tf.set(t, (tf.get(t) || 0) + 1);
  return tf;
}

// 按标题/换页/段落切分成约 850 字的语义块
function chunkDocument(text, file) {
  const isMd = file.ext === '.md' || file.ext === '.markdown' || file.ext === '.mdx';
  const isPdf = file.kind === 'pdf';
  const MAX_CHUNK = 900;
  const chunks = [];

  if (isPdf && text.includes('\f')) {
    const pages = text.split('\f');
    pages.forEach((rawPage, idx) => {
      const pageText = rawPage.trim();
      if (!pageText) return;
      const heading = `第 ${idx + 1} 页`;
      if (pageText.length <= MAX_CHUNK) {
        chunks.push({ heading, text: pageText });
      } else {
        for (let off = 0; off < pageText.length; off += MAX_CHUNK - 120) {
          const piece = pageText.slice(off, off + MAX_CHUNK).trim();
          if (piece) chunks.push({ heading, text: piece });
          if (off + MAX_CHUNK >= pageText.length) break;
        }
      }
    });
    return chunks.slice(0, 120);
  }

  const lines = text.split('\n');
  let heading = '';
  let buf = [];
  let bufLen = 0;
  const flush = () => {
    const body = buf.join('\n').trim();
    if (body) chunks.push({ heading, text: body });
    buf = [];
    bufLen = 0;
  };

  for (const line of lines) {
    if (isMd && /^#{1,4}\s+\S/.test(line)) {
      if (bufLen > 120) flush();
      heading = line.replace(/^#+\s+/, '').trim().slice(0, 80);
    }
    buf.push(line);
    bufLen += line.length + 1;
    if (bufLen >= MAX_CHUNK) {
      flush();
      if (chunks.length >= 80) break;
    }
  }
  if (bufLen > 0 && chunks.length < 80) flush();
  return chunks;
}

function getFileChunks(file, root) {
  const key = `${file.path}:${file.mtimeMs}:${file.size}`;
  const cached = docChunkCache.get(key);
  if (cached) return cached;
  const text = readIndexableText(file, root);
  if (!text.trim()) {
    docChunkCache.set(key, []);
    return [];
  }
  const relTokens = new Set(tokenize(file.rel.replace(/[/\\._-]+/g, ' ')));
  const rawChunks = chunkDocument(text, file);
  const built = rawChunks.map((c) => {
    const headTokens = new Set(tokenize(c.heading));
    const toks = tokenize(c.text);
    return {
      heading: c.heading,
      text: c.text,
      len: Math.max(1, toks.length),
      tf: buildTf(toks),
      headTokens,
      relTokens,
    };
  });
  // 控制缓存上限，防止超大目录撑爆内存
  if (docChunkCache.size > 4000) docChunkCache.clear();
  docChunkCache.set(key, built);
  return built;
}

export function searchKnowledge({ query, globalDirs = [], topicDirs = [], root = '', limit = 5, maxChars = 6500, force = false } = {}) {
  const t0 = Date.now();
  const dirs = collectKnowledgeDirs({ globalDirs, topicDirs });
  if (!dirs.length) return { hits: [], files: [], scannedFiles: 0, ms: 0 };

  const qTokens = [...new Set(tokenize(query))];
  if (!qTokens.length) return { hits: [], files: [], scannedFiles: 0, ms: Date.now() - t0 };

  const allEntries = [];
  const seenFile = new Set();
  let scannedFiles = 0;

  for (const { dir, scope } of dirs) {
    const files = walkDirFiles(dir, force);
    if (!files) continue;
    for (const f of files) {
      if (seenFile.has(f.path)) continue;
      seenFile.add(f.path);
      scannedFiles++;
      const chunks = getFileChunks(f, root);
      for (const ch of chunks) allEntries.push({ file: f, rootDir: dir, scope, chunk: ch });
    }
  }

  if (!allEntries.length) return { hits: [], files: [], scannedFiles, ms: Date.now() - t0 };

  const N = allEntries.length;
  let totalLen = 0;
  const df = new Map();
  for (const e of allEntries) {
    totalLen += e.chunk.len;
    for (const qt of qTokens) {
      if (e.chunk.tf.has(qt) || e.chunk.headTokens.has(qt) || e.chunk.relTokens.has(qt)) {
        df.set(qt, (df.get(qt) || 0) + 1);
      }
    }
  }
  const avgLen = Math.max(1, totalLen / N);
  const k1 = 1.4;
  const b = 0.72;
  const scored = [];

  for (const e of allEntries) {
    let score = 0;
    let matchedTerms = 0;
    for (const qt of qTokens) {
      const f = e.chunk.tf.get(qt) || 0;
      const inHead = e.chunk.headTokens.has(qt);
      const inRel = e.chunk.relTokens.has(qt);
      if (!f && !inHead && !inRel) continue;
      matchedTerms++;
      const docFreq = df.get(qt) || 1;
      const idf = Math.log(1 + (N - docFreq + 0.5) / (docFreq + 0.5));
      // 汉字 2-gram 与英文词比单字更有区分度
      const termWeight = qt.length >= 2 ? 1.4 : 0.45;
      if (f > 0) {
        const bm25 = (f * (k1 + 1)) / (f + k1 * (1 - b + b * (e.chunk.len / avgLen)));
        score += idf * bm25 * termWeight;
      }
      if (inHead) score += idf * 1.8 * termWeight;
      if (inRel) score += idf * 2.2 * termWeight;
    }
    if (score <= 0) continue;
    // 多词同时命中加分，项目专属目录权重 1.6 倍
    const coverage = matchedTerms / Math.min(qTokens.length, 8);
    score *= (1 + coverage * 0.6) * (e.scope === 'project' ? 1.6 : 1.0);
    scored.push({ ...e, score });
  }

  scored.sort((a, b) => b.score - a.score);

  const hits = [];
  const perFile = new Map();
  let usedChars = 0;
  for (const s of scored) {
    if (hits.length >= limit) break;
    const count = perFile.get(s.file.path) || 0;
    if (count >= 2) continue;
    const snippet = s.chunk.text.length > 1400 ? s.chunk.text.slice(0, 1400) + '…' : s.chunk.text;
    if (hits.length > 0 && usedChars + snippet.length > maxChars) continue;
    perFile.set(s.file.path, count + 1);
    usedChars += snippet.length;
    hits.push({
      path: s.file.path,
      rel: s.file.rel,
      rootDir: s.rootDir,
      scope: s.scope,
      name: path.basename(s.file.path),
      heading: s.chunk.heading,
      ext: s.file.ext,
      snippet,
      score: Number(s.score.toFixed(3)),
    });
  }

  const files = [];
  const seenResFile = new Set();
  for (const s of scored) {
    if (files.length >= 8) break;
    if (seenResFile.has(s.file.path)) continue;
    seenResFile.add(s.file.path);
    files.push({ path: s.file.path, rel: s.file.rel, scope: s.scope, name: path.basename(s.file.path) });
  }

  return { hits, files, scannedFiles, ms: Date.now() - t0 };
}

export function formatKnowledgeContext(res, { includePaths = false, includeFiles = false } = {}) {
  if (!res || !res.hits || !res.hits.length) return '';
  const blocks = res.hits.map((h, i) => {
    const tag = h.scope === 'project' ? '项目资料' : '本地知识库';
    const where = h.heading ? `${h.rel} · ${h.heading}` : h.rel;
    return `[${i + 1}]（${tag}）${where}` + (includePaths ? `\n路径：${h.path}` : '') + `\n${h.snippet}`;
  });
  let out = '【本地参考资料（优先参考以下资料作答；若与常识有差异，以本地资料为准并注明出处文件名）】\n\n' + blocks.join('\n\n---\n\n');
  if (includeFiles && res.files && res.files.length > res.hits.length) {
    const extra = res.files.map((f) => `- ${f.rel}` + (includePaths ? `（${f.path}）` : '')).join('\n');
    out += '\n\n【其余相关本地文件】\n' + extra;
  }
  return out;
}

export function toPublicRefs(res) {
  if (!res || !Array.isArray(res.hits) || !res.hits.length) return [];
  const seen = new Set();
  const out = [];
  for (const h of res.hits) {
    const key = `${h.path}#${h.heading || ''}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      path: h.path,
      rel: h.rel,
      name: h.name,
      heading: h.heading || '',
      scope: h.scope,
      ext: h.ext,
    });
    if (out.length >= 6) break;
  }
  return out;
}

// 安全只读读取：仅允许读取落在白名单目录/路径内的文件
export function readKnowledgeFile(rawPath, allowedDirs, root) {
  const expanded = expandHome(rawPath);
  if (!expanded) return { error: 'path' };
  let realTarget;
  try { realTarget = fs.realpathSync(expanded); } catch { return { error: 'not_found' }; }
  let st;
  try { st = fs.statSync(realTarget); } catch { return { error: 'not_found' }; }
  if (!st.isFile()) return { error: 'not_found' };

  let allowed = false;
  for (const rawDir of normalizeDirs(allowedDirs)) {
    let realBase;
    try { realBase = fs.realpathSync(rawDir); } catch { continue; }
    if (realTarget === realBase || realTarget.startsWith(realBase + path.sep)) {
      allowed = true;
      break;
    }
  }
  if (!allowed) return { error: 'forbidden' };

  const ext = path.extname(realTarget).toLowerCase();
  if (ext === '.pdf') {
    const text = readPdfText(realTarget, st.mtimeMs, st.size, root);
    if (!text) return { error: 'pdf_unavailable' };
    const truncated = text.length > MAX_PREVIEW_PDF;
    return {
      name: path.basename(realTarget),
      path: realTarget,
      ext,
      isPdf: true,
      truncated,
      text: truncated ? text.slice(0, MAX_PREVIEW_PDF) + '\n\n……（内容较长，仅预览前部分）' : text,
    };
  }
  if (st.size > MAX_TEXT_BYTES * 2) return { error: 'too_large' };
  const buf = fs.readFileSync(realTarget);
  const probeLen = Math.min(buf.length, 4096);
  for (let i = 0; i < probeLen; i++) if (buf[i] === 0) return { error: 'binary' };
  const full = buf.toString('utf8');
  const truncated = full.length > MAX_PREVIEW_TEXT;
  return {
    name: path.basename(realTarget),
    path: realTarget,
    ext,
    isPdf: false,
    truncated,
    text: truncated ? full.slice(0, MAX_PREVIEW_TEXT) + '\n\n……（内容较长，仅预览前部分）' : full,
  };
}

// 给网页输入框提供本机目录路径自动补全（只列目录名，不读内容）
export function listSubDirs(rawInput) {
  const input = String(rawInput ?? '').trim() || '~';
  const useTilde = input.startsWith('~');
  const expanded = expandHome(input);
  let parentDir = expanded;
  let prefix = '';
  try {
    if (!fs.existsSync(expanded) || !fs.statSync(expanded).isDirectory()) {
      parentDir = path.dirname(expanded);
      prefix = path.basename(expanded).toLowerCase();
    }
  } catch {
    parentDir = path.dirname(expanded);
    prefix = path.basename(expanded).toLowerCase();
  }
  let entries;
  try { entries = fs.readdirSync(parentDir, { withFileTypes: true }); } catch { return []; }
  const home = os.homedir();
  const out = [];
  for (const e of entries) {
    if (out.length >= 24) break;
    if (!e.isDirectory() || e.name.startsWith('.')) continue;
    if (prefix && !e.name.toLowerCase().startsWith(prefix)) continue;
    const full = path.join(parentDir, e.name);
    out.push(useTilde && full.startsWith(home + path.sep) ? '~/' + full.slice(home.length + 1) : full);
  }
  return out.sort();
}
