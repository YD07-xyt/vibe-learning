#!/usr/bin/env node
// 装好以后做的事：install.sh 最后运行它。快捷方式坏了、程序挪了地方，也可以单独运行：node setup.mjs
//   1. 确认本机装了可用的 AI 命令行工具（默认 OpenCode，也支持 dsh、Claude Code）
//   2. 创建快捷方式（macOS 做 .app + 桌面快捷方式；Linux 写 ~/.local/share/applications/vibe-learning.desktop）
//   3. 打开它：服务在后台开起来，浏览器打开首页
//   4. 打印几句用法
// 测试用的环境变量：VIBE_LEARNING_APP_DIR（快捷方式放哪）、VIBE_LEARNING_DESKTOP（桌面快捷方式放哪）、VIBE_LEARNING_NO_OPEN（不打开）
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const NAME = 'Vibe Learning';
const DATA = process.env.VIBE_LEARNING_HOME || process.env.VISUAL_LEARNING_HOME || path.join(os.homedir(), '.vibe-learning');
const PORT = Number(process.env.VIBE_LEARNING_PORT || process.env.VISUAL_LEARNING_PORT) || 4178;
const IS_MAC = process.platform === 'darwin';
const IS_LINUX = process.platform === 'linux';
const notes = [];

if (!IS_MAC && !IS_LINUX) {
  console.error(`Vibe Learning 目前只支持 macOS 和 Linux（当前：${process.platform}）。`);
  process.exit(1);
}

// 1. 检查 AI 命令行工具
const EXTRA_BINS = [
  path.join(os.homedir(), '.opencode', 'bin'),
  path.join(os.homedir(), '.local', 'bin'),
  path.join(os.homedir(), '.npm-global', 'bin'),
  path.join(os.homedir(), '.claude', 'local'),
  path.join(os.homedir(), '.bun', 'bin'),
  '/opt/homebrew/bin',
  '/usr/local/bin',
];
function findCli(name) {
  try {
    const p = execFileSync('/bin/sh', ['-c', `command -v ${name}`], { encoding: 'utf8' }).trim();
    if (p) return p;
  } catch { /* 继续找常见路径 */ }
  for (const dir of EXTRA_BINS) {
    const p = path.join(dir, name);
    try { fs.accessSync(p, fs.constants.X_OK); return p; } catch { /* 下一个 */ }
  }
  return '';
}

const settingsFile = path.join(DATA, 'settings.json');
let curSettings = {};
try {
  const parsed = JSON.parse(fs.readFileSync(settingsFile, 'utf8'));
  if (parsed && typeof parsed === 'object') curSettings = parsed;
} catch { /* 还没有 */ }

const preferred = String(process.env.VIBE_LEARNING_AGENT || curSettings.agent || '').trim().toLowerCase();
let agent = preferred;
let cliPath = agent ? findCli(agent) : '';
if (agent && !cliPath) {
  console.error(`找不到指定的 AI 命令行工具（${agent}）。先装好它，再运行一次。`);
  process.exit(1);
}
if (!agent) {
  for (const cand of ['opencode', 'dsh', 'claude']) {
    const p = findCli(cand);
    if (p) { agent = cand; cliPath = p; break; }
  }
  if (!cliPath) {
    console.error('找不到 opencode、dsh 或 claude 命令。先装好其中任意一个并登录，再运行一次。');
    process.exit(1);
  }
}

fs.mkdirSync(DATA, { recursive: true });
// 如果默认没有装 opencode、自动选了 dsh 或 claude，写入 settings.json 让 serve.mjs 直接用它
if (!preferred && agent !== 'opencode') {
  curSettings.agent = agent;
  fs.writeFileSync(settingsFile, JSON.stringify(curSettings, null, 2) + '\n', 'utf8');
}

if (agent === 'claude') {
  try {
    const st = JSON.parse(execFileSync(cliPath, ['auth', 'status'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 20000 }));
    if (st && st.loggedIn === false) notes.push('Claude Code 还没登录：在终端运行 claude，照提示登录一次，再回来用。');
  } catch { /* 老版本没有这条命令，不管它 */ }
}

// 2. 快捷方式 & 打开
let up = false;
if (IS_MAC) {
  const APP_DIR = process.env.VIBE_LEARNING_APP_DIR || (writable('/Applications') ? '/Applications' : path.join(os.homedir(), 'Applications'));
  const DESKTOP = process.env.VIBE_LEARNING_DESKTOP || path.join(os.homedir(), 'Desktop');
  const APP = path.join(APP_DIR, NAME + '.app');
  fs.mkdirSync(APP_DIR, { recursive: true });
  execFileSync(process.execPath, [path.join(HERE, 'mac', 'make-app.mjs'), APP_DIR], { stdio: 'inherit' });

  const link = path.join(DESKTOP, NAME);
  try {
    let st = null;
    try { st = fs.lstatSync(link); } catch { /* 没有 */ }
    if (st && st.isSymbolicLink()) fs.unlinkSync(link);
    if (!st || st.isSymbolicLink()) {
      fs.symlinkSync(APP, link);
      console.log(`桌面上放了快捷方式：${link}`);
    } else console.log(`桌面上已经有一个「${NAME}」，没有动它。`);
  } catch {
    notes.push(`桌面上的快捷方式没放上（没有权限）。可以在「应用程序」里找到 ${NAME}，把它拖到桌面或程序坞。`);
  }

  if (!process.env.VIBE_LEARNING_NO_OPEN) {
    try {
      execFileSync('/usr/bin/open', [APP]);
      up = await waitUp();
    } catch { /* 下面说 */ }
    if (!up) notes.push(`首页没能自动打开。点一下「${NAME}」图标试试；还不行，看日志 ${path.join(DATA, 'server.log')}。`);
  }
} else if (IS_LINUX) {
  const APP_DIR = process.env.VIBE_LEARNING_APP_DIR || path.join(os.homedir(), '.local', 'share', 'applications');
  const desktopFile = path.join(APP_DIR, 'vibe-learning.desktop');
  const icon = path.join(HERE, 'mac', 'icon.svg');
  const entry = [
    '[Desktop Entry]',
    'Type=Application',
    `Name=${NAME}`,
    'Comment=问一句，AI 边讲边画一张图讲给你听',
    `Exec=${quoteDesktop(process.execPath)} ${quoteDesktop(path.join(HERE, 'serve.mjs'))}`,
    ...(fs.existsSync(icon) ? [`Icon=${icon}`] : []),
    'Terminal=false',
    'Categories=Education;Utility;',
    '',
  ].join('\n');
  try {
    fs.mkdirSync(APP_DIR, { recursive: true });
    fs.writeFileSync(desktopFile, entry, 'utf8');
    console.log(`创建了应用启动器：${desktopFile}`);
  } catch {
    notes.push(`应用菜单快捷方式没写上（没有权限），以后直接运行 node ${path.join(HERE, 'serve.mjs')} 就能打开。`);
  }

  if (!process.env.VIBE_LEARNING_NO_OPEN) {
    try {
      execFileSync(process.execPath, [path.join(HERE, 'serve.mjs')], { stdio: 'inherit' });
      up = await waitUp();
    } catch { /* 下面说 */ }
    if (!up) notes.push(`首页没能自动打开。可以手动运行 node ${path.join(HERE, 'serve.mjs')}，或看日志 ${path.join(DATA, 'server.log')}。`);
  }
}

const agentLabel = agent === 'opencode' ? 'OpenCode' : agent === 'dsh' ? 'dsh' : 'Claude Code';
const openHint = IS_MAC
  ? `  · 点桌面上的「${NAME}」（「应用程序」里也有，可以拖到程序坞）`
  : `  · 在应用菜单里点「${NAME}」，或在终端运行 node ${path.join(HERE, 'serve.mjs').replace(os.homedir(), '~')}`;

console.log(`
✓ Vibe Learning 装好了。${up ? '浏览器里已经打开了首页。' : ''}

以后怎么打开
${openHint}
  · 或者在 OpenCode / dsh / Claude Code 里直接说「打开 Vibe Learning」

怎么用
  1. 在首页写一句想学的东西，按回车。AI 一边讲一边画图；有先后的事，图会分几页，点「下一步」往下翻。
  2. 哪一段没看懂，用鼠标选中它，点「问 AI」，问答会挂在旁边。
  3. 想看看自己懂没懂：鼠标移到回答上，点右上角的复述图标，用自己的话讲一遍，AI 会把你讲的画出来，帮你改对。

要知道的
  · 当前答题后端：${agentLabel}（可在 ${settingsFile.replace(os.homedir(), '~')} 里通过 "agent": "opencode"|"dsh"|"claude" 切换）。
  · 学习记录只存在这台电脑上（${DATA.replace(os.homedir(), '~')}）。
  · AI 默认只读得到每个学习项目自己的文件夹。想让它讲你电脑上的代码、软件，在 AI 助手里说「让 Vibe Learning 能读我电脑上的文件」。
  · 停止服务：node ${path.join(HERE, 'serve.mjs').replace(os.homedir(), '~')} stop
${notes.length ? '\n还要注意\n' + notes.map((n) => '  · ' + n).join('\n') + '\n' : ''}`);

async function waitUp() {
  for (let i = 0; i < 60; i++) {
    await new Promise((r) => setTimeout(r, 250));
    try {
      const r = await fetch(`http://127.0.0.1:${PORT}/__vl`, { signal: AbortSignal.timeout(500) });
      if ((await r.json()).app === 'vibe-learning') return true;
    } catch { /* 还没起来 */ }
  }
  return false;
}

function writable(dir) {
  try { fs.accessSync(dir, fs.constants.W_OK); return true; } catch { return false; }
}

function quoteDesktop(s) {
  return /[\s"'\\$`]/.test(s) ? `"${s.replace(/(["\\$`])/g, '\\$1')}"` : s;
}
