/**
 * Sandboxed Python (Pyodide WebAssembly) Web Worker Runner.
 * Lazy-boots a persistent warm Pyodide worker in the browser, neutralizes network/storage globals
 * after Pyodide init, and executes Python hooks in a restricted safe-builtins namespace.
 * Pure JS — zero SillyTavern/DOM imports.
 */

export const DEFAULT_PYODIDE_BASE_URL = 'https://cdn.jsdelivr.net/pyodide/v0.27.5/full/';

let sharedWorker = null;
let sharedBaseUrl = '';
let reqCounter = 1;
const pending = new Map();

function buildPyodideWorkerSource(baseUrl) {
    return `'use strict';
let pyodide = null;
let ready = false;
const hostPost = self.postMessage.bind(self);

async function boot() {
  if (ready) return;
  importScripts(${JSON.stringify(baseUrl + 'pyodide.js')});
  pyodide = await loadPyodide({ indexURL: ${JSON.stringify(baseUrl)} });
  // Neutralize network/storage globals after Pyodide finishes loading
  for (const k of ['fetch','XMLHttpRequest','WebSocket','EventSource','indexedDB','caches','importScripts']) {
    try { self[k] = undefined; } catch (_) {}
  }
  ready = true;
}

self.onmessage = async function(ev) {
  const { id, code, hookName, payload } = ev.data || {};
  try {
    await boot();
    pyodide.globals.set('_gf_code', String(code || ''));
    pyodide.globals.set('_gf_hook', String(hookName || ''));
    pyodide.globals.set('_gf_payload_json', JSON.stringify(payload || {}));
    const outJson = await pyodide.runPythonAsync(\`
import json, math, re, random, datetime
_ALLOWED = {'math': math, 're': re, 'json': json, 'random': random, 'datetime': datetime}
def _safe_import(name, *a, **kw):
    if name in _ALLOWED: return _ALLOWED[name]
    raise ImportError(f"Module '{name}' is blocked in GameFramework sandbox")
_logs = []
def _safe_print(*a):
    if len(_logs) < 100: _logs.append(" ".join(str(x) for x in a))
_safe_builtins = {
    'abs': abs, 'all': all, 'any': any, 'bool': bool, 'dict': dict, 'enumerate': enumerate,
    'float': float, 'int': int, 'len': len, 'list': list, 'max': max, 'min': min,
    'print': _safe_print, 'range': range, 'round': round, 'set': set, 'sorted': sorted,
    'str': str, 'sum': sum, 'tuple': tuple, 'zip': zip, '__import__': _safe_import,
}
_ns = {'__builtins__': _safe_builtins}
exec(_gf_code, _ns)
_fn = _ns.get(_gf_hook)
if not callable(_fn):
    _out = {'ok': True, 'missing': True, 'result': None, 'logs': _logs}
else:
    _p = json.loads(_gf_payload_json)
    if _gf_hook == 'init_state': _r = _fn(_p.get('ctx'))
    elif _gf_hook == 'on_tool_call': _r = _fn(_p.get('state'), _p.get('call'), _p.get('ctx'))
    else: _r = _fn(_p.get('state'), _p.get('ctx'))
    _out = {'ok': True, 'missing': False, 'result': _r, 'logs': _logs}
json.dumps(_out)
\`);
    hostPost({ id, ...JSON.parse(outJson) });
  } catch (err) {
    hostPost({ id, ok: false, error: err && err.message ? err.message : String(err), logs: [] });
  }
};`;
}

function getOrCreateWorker(baseUrl) {
    if (sharedWorker && sharedBaseUrl === baseUrl) return sharedWorker;
    if (sharedWorker) {
        try { sharedWorker.terminate(); } catch { /* ignore */ }
    }
    const blob = new Blob([buildPyodideWorkerSource(baseUrl)], { type: 'application/javascript' });
    sharedWorker = new Worker(URL.createObjectURL(blob));
    sharedBaseUrl = baseUrl;
    sharedWorker.onmessage = (ev) => {
        const d = ev.data || {};
        const resolver = pending.get(d.id);
        if (resolver) {
            pending.delete(d.id);
            resolver(d);
        }
    };
    return sharedWorker;
}

export function runPythonHook({
    code,
    hookName,
    payload = {},
    pyodideBaseUrl = DEFAULT_PYODIDE_BASE_URL,
    timeoutMs = 25000,
}) {
    if (typeof Worker !== 'function' || typeof Blob !== 'function') {
        return Promise.resolve({ ok: false, error: 'Pyodide browser worker unavailable in Node environment', logs: [] });
    }
    const pyHook = hookName === 'initState' ? 'init_state'
        : hookName === 'onBeforeGenerate' ? 'on_before_generate'
        : hookName === 'onToolCall' ? 'on_tool_call'
        : hookName === 'onAfterGenerate' ? 'on_after_generate'
        : hookName;

    return new Promise((resolve) => {
        const worker = getOrCreateWorker(pyodideBaseUrl || DEFAULT_PYODIDE_BASE_URL);
        const id = reqCounter++;
        const timer = setTimeout(() => {
            pending.delete(id);
            resolve({ ok: false, timedOut: true, error: `Python hook timed out after ${timeoutMs}ms`, logs: [] });
        }, timeoutMs);
        pending.set(id, (res) => {
            clearTimeout(timer);
            resolve(res);
        });
        worker.postMessage({ id, code, hookName: pyHook, payload });
    });
}
