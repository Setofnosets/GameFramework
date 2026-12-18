/**
 * Tier 1 Declarative MVU-Style Engine:
 * - Typed stat_data schema validation & clamping
 * - Safe zero-eval recursive-descent formula evaluator for computed derived stats
 * - Data-driven condition -> patch/event EventPacks (with `once` tracking)
 * Pure JS — zero DOM/SillyTavern dependencies.
 */

import { applyPatch, deepClone, clampNumber } from '../store/json-patch.js';

export function getPathValue(obj, path) {
    if (!path || obj == null) return undefined;
    const parts = String(path).split('.').filter(Boolean);
    let cur = obj;
    for (const p of parts) {
        if (cur == null || typeof cur !== 'object') return undefined;
        cur = cur[p];
    }
    return cur;
}

export function setPathValue(obj, path, value) {
    const parts = String(path || '').split('.').filter(Boolean);
    if (!parts.length) return obj;
    let cur = obj;
    for (let i = 0; i < parts.length - 1; i++) {
        const p = parts[i];
        if (!cur[p] || typeof cur[p] !== 'object') cur[p] = {};
        cur = cur[p];
    }
    cur[parts[parts.length - 1]] = value;
    return obj;
}

/**
 * Validates and coerces stat_data against a declarative typed schema.
 */
export function validateStatData(schema = {}, rawData = {}) {
    const data = deepClone(rawData && typeof rawData === 'object' ? rawData : {});
    if (!schema || typeof schema !== 'object') return data;

    for (const [key, def] of Object.entries(schema)) {
        if (!def || typeof def !== 'object') continue;
        let val = data[key];
        if (val === undefined) {
            val = def.default !== undefined ? deepClone(def.default) : (
                def.type === 'number' || def.type === 'meter' ? (def.min ?? 0)
                : def.type === 'boolean' ? false
                : def.type === 'list' ? []
                : def.type === 'object' ? {}
                : ''
            );
        }
        if (def.type === 'meter' || def.type === 'number') {
            const n = Number(val);
            const fallback = Number(def.default ?? def.min ?? 0);
            const num = Number.isFinite(n) ? n : fallback;
            const lo = def.min !== undefined ? Number(def.min) : -Infinity;
            const hi = def.max !== undefined ? Number(def.max) : Infinity;
            data[key] = clampNumber(num, lo, hi);
        } else if (def.type === 'boolean') {
            data[key] = Boolean(val);
        } else if (def.type === 'list') {
            data[key] = Array.isArray(val) ? val : [val].filter(v => v !== '');
        } else if (def.type === 'object') {
            data[key] = (val && typeof val === 'object' && !Array.isArray(val)) ? val : {};
        } else {
            data[key] = String(val ?? '');
        }
    }
    return data;
}

// ── Safe Zero-Eval Recursive-Descent Formula Evaluator ──────────────────────

const SAFE_FNS = {
    min: (...a) => Math.min(...a),
    max: (...a) => Math.max(...a),
    floor: (x) => Math.floor(x),
    ceil: (x) => Math.ceil(x),
    round: (x) => Math.round(x),
    abs: (x) => Math.abs(x),
    clamp: (x, lo, hi) => Math.min(hi, Math.max(lo, x)),
    pow: (x, y) => {
        const v = Math.pow(x, y);
        return Number.isFinite(v) ? v : 0;
    },
};

function tokenizeFormula(expr) {
    const tokens = [];
    const s = String(expr || '');
    let i = 0;
    while (i < s.length) {
        const ch = s[i];
        if (/\s/.test(ch)) { i++; continue; }
        if (/[0-9.]/.test(ch)) {
            let num = '';
            while (i < s.length && /[0-9.]/.test(s[i])) num += s[i++];
            tokens.push({ type: 'num', val: Number(num) });
            continue;
        }
        if (/[A-Za-z_]/.test(ch)) {
            let id = '';
            while (i < s.length && /[A-Za-z0-9_.]/.test(s[i])) id += s[i++];
            tokens.push({ type: 'id', val: id });
            continue;
        }
        if ('+-*/%(),'.includes(ch)) {
            tokens.push({ type: 'op', val: ch });
            i++;
            continue;
        }
        throw new Error(`Unexpected character "${ch}" in formula`);
    }
    return tokens;
}

export function evaluateFormula(expr, vars = {}) {
    const tokens = tokenizeFormula(expr);
    let pos = 0;
    const peek = () => tokens[pos];
    const consume = () => tokens[pos++];

    function parseExpr() {
        let left = parseTerm();
        while (peek()?.type === 'op' && (peek().val === '+' || peek().val === '-')) {
            const op = consume().val;
            const right = parseTerm();
            left = op === '+' ? left + right : left - right;
        }
        return left;
    }

    function parseTerm() {
        let left = parseUnary();
        while (peek()?.type === 'op' && (peek().val === '*' || peek().val === '/' || peek().val === '%')) {
            const op = consume().val;
            const right = parseUnary();
            if (op === '*') left *= right;
            else if (op === '/') left = right === 0 ? 0 : left / right;
            else left = right === 0 ? 0 : left % right;
        }
        return left;
    }

    function parseUnary() {
        if (peek()?.type === 'op' && peek().val === '-') {
            consume();
            return -parseUnary();
        }
        if (peek()?.type === 'op' && peek().val === '+') {
            consume();
            return parseUnary();
        }
        return parsePrimary();
    }

    function parsePrimary() {
        const t = peek();
        if (!t) return 0;
        if (t.type === 'num') {
            consume();
            return Number.isFinite(t.val) ? t.val : 0;
        }
        if (t.type === 'op' && t.val === '(') {
            consume();
            const val = parseExpr();
            if (peek()?.val === ')') consume();
            return val;
        }
        if (t.type === 'id') {
            consume();
            if (peek()?.type === 'op' && peek().val === '(') {
                consume();
                const args = [];
                if (peek()?.val !== ')') {
                    args.push(parseExpr());
                    while (peek()?.val === ',') {
                        consume();
                        args.push(parseExpr());
                    }
                }
                if (peek()?.val === ')') consume();
                const fn = SAFE_FNS[t.val.toLowerCase()];
                return fn ? fn(...args) : 0;
            }
            const v = getPathValue(vars, t.val);
            const n = Number(v);
            return Number.isFinite(n) ? n : 0;
        }
        return 0;
    }

    const out = parseExpr();
    return Number.isFinite(out) ? out : 0;
}

export function applyComputedFormulas(formulas = {}, rawData = {}) {
    const data = deepClone(rawData || {});
    if (!formulas || typeof formulas !== 'object') return data;
    for (const [targetPath, expr] of Object.entries(formulas)) {
        if (typeof expr !== 'string' || !expr.trim()) continue;
        try {
            const val = evaluateFormula(expr, data);
            setPathValue(data, targetPath, val);
        } catch { /* ignore invalid formula */ }
    }
    return data;
}

// ── Data-Driven EventPack Engine ────────────────────────────────────────────

export function evaluateCondition(cond, data = {}, ctx = {}) {
    if (!cond || typeof cond !== 'object') return true;
    if (cond.decision) {
        const dec = ctx?.hostState?.decisions?.[String(cond.decision)];
        if (!dec) return false;
        if (cond.value === undefined) return Boolean(dec.triggered);
        if (typeof cond.value === 'number' && dec.probability !== undefined) {
            return Number(dec.probability) >= cond.value;
        }
        return (dec.choice ?? dec.triggered) == cond.value;
    }
    const actual = cond.path?.startsWith('$decisions.')
        ? getPathValue(ctx?.hostState?.decisions, cond.path.slice(11))
        : (cond.path?.startsWith('$ctx.')
            ? getPathValue(ctx, cond.path.slice(5))
            : getPathValue(data, cond.path));
    const expected = cond.value;
    switch (cond.op || '==') {
        case '==': return actual == expected;
        case '!=': return actual != expected;
        case '>': return Number(actual) > Number(expected);
        case '>=': return Number(actual) >= Number(expected);
        case '<': return Number(actual) < Number(expected);
        case '<=': return Number(actual) <= Number(expected);
        case 'includes':
            if (Array.isArray(actual)) return actual.includes(expected);
            return String(actual ?? '').toLowerCase().includes(String(expected ?? '').toLowerCase());
        case 'matches':
            try { return new RegExp(String(expected), 'i').test(String(actual ?? '')); }
            catch { return false; }
        default:
            return false;
    }
}

export function evaluateEventPacks(eventPacks = [], rawData = {}, firedEventIds = [], ctx = {}) {
    let data = deepClone(rawData || {});
    const fired = new Set(firedEventIds || []);
    const newlyFired = [];
    const injections = [];

    for (const rule of eventPacks || []) {
        if (!rule || rule.disabled) continue;
        const id = String(rule.id || rule.name || 'evt');
        if (rule.once && fired.has(id)) continue;

        if (rule.decision && typeof rule.decision === 'object') {
            const decId = String(rule.decision.id || rule.id || rule.name || 'rule');
            const dec = ctx?.hostState?.decisions?.[decId];
            if (!dec || !dec.triggered) continue;
        }

        const conds = Array.isArray(rule.when) ? rule.when : [];
        const allPass = conds.every(c => evaluateCondition(c, data, ctx));
        if (!allPass) continue;

        const then = rule.then || {};
        if (Array.isArray(then.patch) && then.patch.length) {
            const res = applyPatch(data, then.patch);
            data = res.doc;
        }
        if (then.set && typeof then.set === 'object') {
            for (const [k, v] of Object.entries(then.set)) {
                setPathValue(data, k, deepClone(v));
            }
        }
        if (then.unlockFlag) {
            if (!Array.isArray(data.flags)) data.flags = [];
            if (!data.flags.includes(then.unlockFlag)) data.flags.push(then.unlockFlag);
        }
        if (then.injectEvent) {
            injections.push(String(then.injectEvent));
        }

        fired.add(id);
        newlyFired.push(id);
    }

    return {
        data,
        firedEventIds: [...fired],
        newlyFired,
        injections,
    };
}
