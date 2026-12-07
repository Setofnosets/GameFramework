/**
 * Sandboxed JavaScript Hook Runner:
 * - Browser: Ephemeral Blob Web Worker with dangerous globals shadowed + 1500ms watchdog termination.
 * - Node/Vitest: Dynamic `node:vm` isolated context with timeout (never imported in browser).
 * Pure JS — zero SillyTavern/DOM imports.
 */

const DEFAULT_TIMEOUT_MS = 1500;
const MAX_LOGS = 100;

function cloneJson(v) {
    if (v === undefined) return undefined;
    return JSON.parse(JSON.stringify(v));
}

function buildWorkerSource() {
    return `'use strict';
const hostPost = self.postMessage.bind(self);
self.onmessage = async function(ev) {
  const { code, hookName, payload } = ev.data || {};
  const logs = [];
  const logFn = (lvl) => (...args) => {
    if (logs.length >= ${MAX_LOGS}) return;
    logs.push((lvl ? '[' + lvl + '] ' : '') + args.map(a => typeof a === 'object' ? JSON.stringify(a) : String(a)).join(' '));
  };
  const sandboxConsole = Object.freeze({ log: logFn(''), info: logFn('info'), warn: logFn('warn'), error: logFn('error') });
  try {
    const wrapped = new Function(
      'console','fetch','XMLHttpRequest','importScripts','WebSocket','EventSource',
      'indexedDB','caches','navigator','self','globalThis','postMessage','close','Worker','SharedWorker',
      '"use strict";\\n' + code + '\\n;return (typeof ' + hookName + ' === "function") ? ' + hookName + ' : null;'
    );
    const fn = wrapped(sandboxConsole, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined);
    if (typeof fn !== 'function') {
      hostPost({ ok: true, missing: true, result: null, logs });
      return;
    }
    const p = payload || {};
    let res;
    if (hookName === 'initState') res = await fn(p.ctx);
    else if (hookName === 'onToolCall') res = await fn(p.state, p.call, p.ctx);
    else res = await fn(p.state, p.ctx);
    hostPost({ ok: true, missing: false, result: res === undefined ? null : JSON.parse(JSON.stringify(res)), logs });
  } catch (err) {
    hostPost({ ok: false, error: err && err.message ? err.message : String(err), logs });
  }
};`;
}

function runInBrowserWorker({ code, hookName, payload, timeoutMs }) {
    return new Promise((resolve) => {
        const blob = new Blob([buildWorkerSource()], { type: 'application/javascript' });
        const url = URL.createObjectURL(blob);
        const worker = new Worker(url);
        let settled = false;

        const finish = (out) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            try { worker.terminate(); } catch { /* ignore */ }
            try { URL.revokeObjectURL(url); } catch { /* ignore */ }
            resolve(out);
        };

        const timer = setTimeout(() => {
            finish({ ok: false, timedOut: true, error: `Script timed out after ${timeoutMs}ms`, logs: [] });
        }, timeoutMs);

        worker.onmessage = (ev) => finish(ev.data || { ok: false, error: 'Empty worker response', logs: [] });
        worker.onerror = (err) => finish({ ok: false, error: err?.message || 'Worker runtime error', logs: [] });
        worker.postMessage({ code, hookName, payload: cloneJson(payload) });
    });
}

async function runInNodeVm({ code, hookName, payload, timeoutMs }) {
    const vm = await import('node:vm');
    const logs = [];
    const logFn = (lvl) => (...args) => {
        if (logs.length >= MAX_LOGS) return;
        logs.push((lvl ? `[${lvl}] ` : '') + args.map(a => (typeof a === 'object' ? JSON.stringify(a) : String(a))).join(' '));
    };
    const sandbox = Object.create(null);
    sandbox.console = Object.freeze({ log: logFn(''), info: logFn('info'), warn: logFn('warn'), error: logFn('error') });
    sandbox.Math = Math;
    sandbox.JSON = JSON;
    sandbox.Date = Date;
    sandbox.Number = Number;
    sandbox.String = String;
    sandbox.Boolean = Boolean;
    sandbox.Array = Array;
    sandbox.Object = Object;
    sandbox.__payload = cloneJson(payload || {});

    const ctx = vm.createContext(sandbox);
    const runnerCode = `
        "use strict";
        ${code}
        ;(function() {
            if (typeof ${hookName} !== 'function') return { __missing: true };
            const p = __payload;
            if ('${hookName}' === 'initState') return ${hookName}(p.ctx);
            if ('${hookName}' === 'onToolCall') return ${hookName}(p.state, p.call, p.ctx);
            return ${hookName}(p.state, p.ctx);
        })();
    `;
    try {
        const raw = vm.runInContext(runnerCode, ctx, { timeout: timeoutMs });
        if (raw && raw.__missing) return { ok: true, missing: true, result: null, logs };
        return { ok: true, missing: false, result: raw === undefined ? null : cloneJson(raw), logs };
    } catch (err) {
        const timedOut = /timed out/i.test(err?.message || '');
        return { ok: false, timedOut, error: err?.message || String(err), logs };
    }
}

export async function runJsHook({ code, hookName, payload = {}, timeoutMs = DEFAULT_TIMEOUT_MS }) {
    if (!/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(String(hookName || ''))) {
        return { ok: false, error: 'Invalid hook name', logs: [] };
    }
    if (typeof Worker === 'function' && typeof Blob === 'function' && typeof URL?.createObjectURL === 'function') {
        return await runInBrowserWorker({ code, hookName, payload, timeoutMs });
    }
    return await runInNodeVm({ code, hookName, payload, timeoutMs });
}
