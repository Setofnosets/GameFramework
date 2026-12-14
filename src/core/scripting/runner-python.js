/**
 * Sandboxed Python (Pyodide WebAssembly) Web Worker Runner.
 * Lazy-boots a persistent warm Pyodide worker in the browser, neutralizes network/storage globals
 * after Pyodide init, and executes Python hooks in a restricted safe-builtins namespace.
 * Pure JS — zero SillyTavern/DOM imports.
 */

import { PYTHON_SANDBOX_BOOTSTRAP } from './python-bootstrap.js';

export const DEFAULT_PYODIDE_BASE_URL = 'https://cdn.jsdelivr.net/pyodide/v0.27.5/full/';

let sharedWorker = null;
let sharedBaseUrl = '';
let reqCounter = 1;
const pending = new Map();

function buildPyodideWorkerSource(baseUrl) {
    return `'use strict';
let pyodide = null;
let booting = null;
const hostPost = self.postMessage.bind(self);

async function boot() {
  importScripts(${JSON.stringify(baseUrl + 'pyodide.js')});
  pyodide = await loadPyodide({ indexURL: ${JSON.stringify(baseUrl)} });
  // Neutralize network/storage globals after Pyodide finishes loading
  for (const k of ['fetch','XMLHttpRequest','WebSocket','EventSource','indexedDB','caches','importScripts']) {
    try { self[k] = undefined; } catch (_) {}
  }
  pyodide.runPython(${JSON.stringify(PYTHON_SANDBOX_BOOTSTRAP)});
}

self.onmessage = async function(ev) {
  const { id, code, hookName, payload } = ev.data || {};
  try {
    await (booting ??= boot());
    const outJson = pyodide.globals.get('run_sandboxed_hook')(String(code || ''), String(hookName || ''), JSON.stringify(payload || {}));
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
    return new Promise((resolve) => {
        const worker = getOrCreateWorker(pyodideBaseUrl || DEFAULT_PYODIDE_BASE_URL);
        const id = reqCounter++;
        const timer = setTimeout(() => {
            pending.delete(id);
            // A stuck hook would block every later call, so start over with a new worker.
            if (sharedWorker === worker) {
                worker.terminate();
                sharedWorker = null;
            }
            resolve({ ok: false, timedOut: true, error: `Python hook timed out after ${timeoutMs}ms`, logs: [] });
        }, timeoutMs);
        pending.set(id, (res) => {
            clearTimeout(timer);
            resolve(res);
        });
        worker.postMessage({ id, code, hookName, payload });
    });
}
