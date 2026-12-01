// 直连 HTTP SSE 快速通道：读取本机 OpenCode / dsh 的 Provider 配置，直接发起流式请求。
// 省去 CLI 进程冷启动与编程工具 schema 负载，吃满 Prompt Cache；失败且尚未输出正文时可无缝回退 CLI。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

function stripJsonc(raw) {
  let out = '';
  let inStr = false;
  let esc = false;
  let inLine = false;
  let inBlock = false;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    const next = raw[i + 1];
    if (inLine) {
      if (ch === '\n') { inLine = false; out += ch; }
      continue;
    }
    if (inBlock) {
      if (ch === '*' && next === '/') { inBlock = false; i++; }
      continue;
    }
    if (inStr) {
      out += ch;
      if (esc) esc = false;
      else if (ch === '\\') esc = true;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') { inStr = true; out += ch; continue; }
    if (ch === '/' && next === '/') { inLine = true; i++; continue; }
    if (ch === '/' && next === '*') { inBlock = true; i++; continue; }
    out += ch;
  }
  return out.replace(/,\s*([}\]])/g, '$1');
}

function readJsonc(file) {
  try { return JSON.parse(stripJsonc(fs.readFileSync(file, 'utf8'))); } catch { return null; }
}

function readText(file) {
  try { return fs.readFileSync(file, 'utf8'); } catch { return ''; }
}

function unquoteYaml(v) {
  const s = String(v ?? '').trim();
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) return s.slice(1, -1);
  return s;
}

function loadOpenCodeProviders() {
  const cfgDir = process.env.XDG_CONFIG_HOME
    ? path.join(process.env.XDG_CONFIG_HOME, 'opencode')
    : path.join(os.homedir(), '.config', 'opencode');
  const out = {};
  for (const name of ['opencode.json', 'opencode.jsonc']) {
    const cfg = readJsonc(path.join(cfgDir, name));
    if (!cfg || typeof cfg.provider !== 'object') continue;
    for (const [id, p] of Object.entries(cfg.provider)) {
      if (!p || typeof p !== 'object') continue;
      const opts = p.options && typeof p.options === 'object' ? p.options : {};
      const baseURL = String(opts.baseURL || p.baseURL || '').trim().replace(/\/+$/, '');
      let apiKey = String(opts.apiKey || p.apiKey || '').trim();
      if (!apiKey && typeof opts.apiKeyEnv === 'string') apiKey = String(process.env[opts.apiKeyEnv] || '').trim();
      if (!baseURL || !apiKey) continue;
      const npm = String(p.npm || '');
      const api = String(p.api || '');
      const protocol = (/anthropic/i.test(npm) || /anthropic/i.test(api)) ? 'anthropic' : 'openai';
      out[id] = {
        id,
        protocol,
        baseURL,
        apiKey,
        headers: opts.headers && typeof opts.headers === 'object' ? opts.headers : {},
        models: p.models && typeof p.models === 'object' ? p.models : {},
      };
    }
  }
  return out;
}

function loadDshDotEnv(home) {
  const env = {};
  const txt = readText(path.join(home, '.env'));
  for (const line of txt.split(/\r?\n/)) {
    const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/.exec(line);
    if (m) env[m[1]] = unquoteYaml(m[2]);
  }
  return env;
}

function loadDshProviders() {
  const home = process.env.DSH_HOME || path.join(os.homedir(), '.dsh');
  const dotEnv = loadDshDotEnv(home);
  const out = {};
  for (const prof of ['web', 'headless']) {
    const yml = readText(path.join(home, 'profiles', prof, 'cordis.patch.yml'));
    if (!yml) continue;
    const lines = yml.split(/\r?\n/);
    const start = lines.findIndex((l) => /^-\s+id:\s*['"]?llm-pi-ai['"]?\s*$/.test(l));
    if (start < 0) continue;
    let end = lines.length;
    for (let i = start + 1; i < lines.length; i++) if (/^-\s/.test(lines[i])) { end = i; break; }
    const block = lines.slice(start, end);
    let provIndent = -1;
    let keyIndent = -1;
    let cur = '';
    const map = {};
    for (const line of block) {
      if (!line.trim() || /^\s*#/.test(line)) continue;
      const indent = line.match(/^(\s*)/)[1].length;
      if (provIndent < 0) {
        if (/^\s+providers:\s*$/.test(line)) provIndent = indent;
        continue;
      }
      if (indent <= provIndent) break;
      if (keyIndent < 0 || indent === keyIndent) {
        const m = line.match(/^\s+([^:\s][^:]*?):\s*$/);
        if (m) {
          keyIndent = indent;
          cur = unquoteYaml(m[1]);
          map[cur] = map[cur] || {};
        }
        continue;
      }
      if (!cur || indent > keyIndent + 4) continue;
      const kv = line.match(/^\s+(api|baseURL|apiKey|apiKeyEnv):\s*(.+)$/);
      if (kv) map[cur][kv[1]] = unquoteYaml(kv[2]);
    }
    for (const [id, p] of Object.entries(map)) {
      const baseURL = String(p.baseURL || '').replace(/\/+$/, '');
      const apiKey = p.apiKey || (p.apiKeyEnv ? (process.env[p.apiKeyEnv] || dotEnv[p.apiKeyEnv] || '') : '');
      if (!baseURL || !apiKey) continue;
      const protocol = /anthropic/i.test(String(p.api || '')) ? 'anthropic' : 'openai';
      out[id] = { id, protocol, baseURL, apiKey, headers: {}, models: {} };
    }
  }
  return out;
}

let provCache = { at: 0, opencode: null, dsh: null };
function getProviders(agent, refresh = false) {
  const now = Date.now();
  if (!refresh && provCache[agent] && now - provCache.at < 15_000) return provCache[agent];
  provCache.opencode = loadOpenCodeProviders();
  provCache.dsh = loadDshProviders();
  provCache.at = now;
  return provCache[agent] || {};
}

export function resolveDirectSpec(agent, modelSpec) {
  if (agent !== 'opencode' && agent !== 'dsh') return null;
  const raw = String(modelSpec || '').trim();
  const slash = raw.indexOf('/');
  if (slash <= 0) return null;
  const providerId = raw.slice(0, slash);
  let modelPart = raw.slice(slash + 1);
  let variant = '';
  const hash = modelPart.indexOf('#');
  if (hash > 0) {
    variant = modelPart.slice(hash + 1);
    modelPart = modelPart.slice(0, hash);
  }
  const providers = getProviders(agent);
  const prov = providers[providerId];
  if (!prov) return null;
  const modelDef = prov.models[modelPart];
  const modelId = (modelDef && typeof modelDef.id === 'string' && modelDef.id) ? modelDef.id : modelPart;
  return {
    provider: providerId,
    modelId,
    variant,
    protocol: prov.protocol,
    baseURL: prov.baseURL,
    apiKey: prov.apiKey,
    headers: prov.headers || {},
    displayModel: `${providerId}/${modelPart}${variant ? '#' + variant : ''}`,
  };
}

// 检测该提问是否明显需要本机 Agent 工具（写 files/、联网查最新内容、读任意本机路径）
export function needsAgentTools(text) {
  const s = String(text ?? '');
  if (/存成|存到|保存(?:到|成|下来|一份)|写入|速查表|files\//i.test(s)) return true;
  if (/https?:\/\/|上网|联网|搜一下|搜索一下|查一下最新|官网文档|今天的新闻/i.test(s)) return true;
  if (/(?:^|\s)(?:~\/|\/(?:home|Users|etc|var|opt|usr)\/)/.test(s)) return true;
  return false;
}

function classifyHttpError(status, msg) {
  const s = String(msg ?? '');
  if (status === 401 || status === 403 || /api key|auth|unauthorized|401/i.test(s)) return 'session_expired';
  if (status === 429 || status === 529 || /rate.?limit|overloaded|429|529/i.test(s)) return 'rate_limited';
  if (/context|too long|max.*token/i.test(s)) return 'prompt_too_large';
  if (/ECONNREFUSED|ECONNRESET|ENOTFOUND|ETIMEDOUT|fetch failed|network|socket/i.test(s)) return 'network';
  return 'upstream_error';
}

export function startDirectHttp({ spec, system = '', staticPrefix = '', prompt = '', maxTokens = 8192, thinkingBudget = 0, onDelta = () => {}, onStatus = () => {} }) {
  const ctl = new AbortController();
  let text = '';
  let over = false;
  let settle;
  const done = new Promise((r) => { settle = r; });
  const finish = (o) => { if (!over) { over = true; settle(o); } };

  (async () => {
    try {
      if (spec.protocol === 'anthropic') {
        await runAnthropic({
          spec, system, staticPrefix, prompt, maxTokens, thinkingBudget, signal: ctl.signal,
          onThinking: () => { if (!over && !text) onStatus('在思考', false); },
          onChunk: (d) => {
            text += d;
            if (!over) onDelta(d);
          },
        });
      } else {
        await runOpenAI({ spec, system, staticPrefix, prompt, maxTokens, signal: ctl.signal, onChunk: (d) => {
          text += d;
          if (!over) onDelta(d);
        } });
      }
      if (!text.trim()) {
        finish({ error: 'upstream_error', message: 'empty response', text, emitted: false });
      } else {
        finish({ text, model: spec.displayModel, direct: true });
      }
    } catch (e) {
      if (ctl.signal.aborted) {
        finish({ error: 'cancelled', text, emitted: text.length > 0 });
        return;
      }
      const status = e?.httpStatus || 0;
      const msg = String(e?.message || e || 'http error').slice(0, 400);
      finish({ error: classifyHttpError(status, msg), message: msg, text, emitted: text.length > 0, httpStatus: status });
    }
  })();

  return {
    done,
    kill: () => {
      if (!over) {
        finish({ error: 'cancelled', text, emitted: text.length > 0 });
        ctl.abort();
      }
    },
  };
}

async function fetchAnthropicStream({ spec, system, staticPrefix, prompt, maxTokens, thinkingBudget, signal, useCache, useThinking }) {
  const headers = {
    'content-type': 'application/json',
    'x-api-key': spec.apiKey,
    'anthropic-version': '2023-06-01',
    ...spec.headers,
  };
  const effMax = useThinking && thinkingBudget >= 1024 ? Math.max(maxTokens, thinkingBudget + 1024) : maxTokens;
  const body = {
    model: spec.modelId,
    max_tokens: effMax,
    stream: true,
    messages: staticPrefix && useCache
      ? [{ role: 'user', content: [{ type: 'text', text: staticPrefix, cache_control: { type: 'ephemeral' } }, { type: 'text', text: prompt }] }]
      : [{ role: 'user', content: staticPrefix ? `${staticPrefix}\n\n${prompt}` : prompt }],
  };
  if (useThinking && thinkingBudget >= 1024) {
    body.thinking = { type: 'enabled', budget_tokens: thinkingBudget };
  }
  if (system) {
    body.system = useCache
      ? [{ type: 'text', text: system, cache_control: { type: 'ephemeral' } }]
      : system;
  }
  return fetch(`${spec.baseURL}/messages`, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
    signal,
  });
}

async function runAnthropic({ spec, system, staticPrefix, prompt, maxTokens, thinkingBudget, signal, onThinking, onChunk }) {
  const wantThink = Number(thinkingBudget) >= 1024;
  let r = await fetchAnthropicStream({ spec, system, staticPrefix, prompt, maxTokens, thinkingBudget, signal, useCache: true, useThinking: wantThink });
  // 部分中转代理不支持 cache_control / thinking / 数组 system，遇到 400 自动降级重试一次
  if (r.status === 400) {
    await r.text().catch(() => '');
    r = await fetchAnthropicStream({ spec, system, staticPrefix, prompt, maxTokens, thinkingBudget: 0, signal, useCache: false, useThinking: false });
  }
  if (!r.ok || !r.body) {
    const errText = await r.text().catch(() => '');
    const err = new Error(`HTTP ${r.status}: ${errText.slice(0, 300)}`);
    err.httpStatus = r.status;
    throw err;
  }
  const dec = new TextDecoder();
  let buf = '';
  let notifiedThink = false;
  for await (const chunk of r.body) {
    buf += dec.decode(chunk, { stream: true });
    let idx;
    while ((idx = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, idx).trim();
      buf = buf.slice(idx + 1);
      if (!line.startsWith('data:')) continue;
      const raw = line.slice(5).trim();
      if (!raw || raw === '[DONE]') continue;
      let o;
      try { o = JSON.parse(raw); } catch { continue; }
      if (o.type === 'content_block_delta' && o.delta?.type === 'thinking_delta') {
        if (!notifiedThink && onThinking) { notifiedThink = true; onThinking(); }
      } else if (o.type === 'content_block_delta' && o.delta?.type === 'text_delta' && typeof o.delta.text === 'string') {
        onChunk(o.delta.text);
      } else if (o.type === 'error') {
        const msg = o.error?.message || o.message || 'anthropic stream error';
        const err = new Error(msg);
        err.httpStatus = 500;
        throw err;
      }
    }
  }
}

async function runOpenAI({ spec, system, staticPrefix, prompt, maxTokens, signal, onChunk }) {
  const headers = {
    'content-type': 'application/json',
    authorization: `Bearer ${spec.apiKey}`,
    ...spec.headers,
  };
  const messages = [];
  if (system) messages.push({ role: 'system', content: system });
  messages.push({ role: 'user', content: staticPrefix ? `${staticPrefix}\n\n${prompt}` : prompt });
  const r = await fetch(`${spec.baseURL}/chat/completions`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ model: spec.modelId, max_tokens: maxTokens, stream: true, messages }),
    signal,
  });
  if (!r.ok || !r.body) {
    const errText = await r.text().catch(() => '');
    const err = new Error(`HTTP ${r.status}: ${errText.slice(0, 300)}`);
    err.httpStatus = r.status;
    throw err;
  }
  const dec = new TextDecoder();
  let buf = '';
  for await (const chunk of r.body) {
    buf += dec.decode(chunk, { stream: true });
    let idx;
    while ((idx = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, idx).trim();
      buf = buf.slice(idx + 1);
      if (!line.startsWith('data:')) continue;
      const raw = line.slice(5).trim();
      if (!raw || raw === '[DONE]') continue;
      let o;
      try { o = JSON.parse(raw); } catch { continue; }
      const d = o.choices?.[0]?.delta?.content;
      if (typeof d === 'string' && d) onChunk(d);
      else if (o.error) {
        const err = new Error(o.error.message || 'openai stream error');
        err.httpStatus = 500;
        throw err;
      }
    }
  }
}
