/**
 * Tolerant JSON-object extraction from LLM replies. Pure.
 *
 * Handles: <think>/<reasoning> blocks (closed, or a dangling "</think>" with the opening tag
 * stripped by the host), several fenced blocks, prose around the JSON, braces inside strings,
 * trailing commas. Tries candidates in order and returns the first object that `accept` likes
 * (or, failing that, the first parseable object).
 */

const THINK_BLOCK_RE = /<(think|thinking|reasoning)>[\s\S]*?<\/\1>/gi;

export function stripReasoning(text) {
    let s = String(text ?? '');
    s = s.replace(THINK_BLOCK_RE, '');
    // Some hosts drop the opening tag but keep "</think>": everything before it is reasoning.
    const dangling = s.search(/<\/(think|thinking|reasoning)>/i);
    if (dangling !== -1) s = s.slice(s.indexOf('>', dangling) + 1);
    // An unterminated opening tag (cut-off reasoning) — drop from it onward only if JSON precedes it.
    return s.trim();
}

export function tryParse(str) {
    const t = String(str || '').trim();
    if (!t) return { value: null, error: 'empty' };
    try {
        return { value: JSON.parse(t), error: null };
    } catch (err) {
        try {
            return { value: JSON.parse(t.replace(/,\s*([}\]])/g, '$1')), error: null };
        } catch {
            return { value: null, error: err.message };
        }
    }
}

/** Yields every balanced top-level {...} span, string- and escape-aware. */
export function* balancedObjects(source) {
    let cursor = 0;
    while (cursor < source.length) {
        const start = source.indexOf('{', cursor);
        if (start < 0) return;
        let depth = 0;
        let inString = false;
        let escaped = false;
        let end = -1;
        for (let i = start; i < source.length; i++) {
            const ch = source[i];
            if (inString) {
                if (escaped) escaped = false;
                else if (ch === '\\') escaped = true;
                else if (ch === '"') inString = false;
                continue;
            }
            if (ch === '"') inString = true;
            else if (ch === '{') depth++;
            else if (ch === '}') {
                depth--;
                if (depth === 0) { end = i; break; }
            }
        }
        if (end === -1) {
            // Unbalanced (truncated reply): offer the tail so trailing-comma repair can still try.
            yield source.slice(start);
            return;
        }
        yield source.slice(start, end + 1);
        cursor = end + 1;
    }
}

const isObj = (v) => v && typeof v === 'object' && !Array.isArray(v);

/**
 * @param {string|object} raw LLM reply (an already-parsed object is returned as-is)
 * @param {{ accept?: (obj: object) => boolean }} [opts]
 * @returns {{ value: object|null, error: string|null }}
 */
export function extractJsonObject(raw, { accept = null } = {}) {
    if (isObj(raw)) return { value: raw, error: null };
    const text = String(raw ?? '').trim();
    if (!text) return { value: null, error: 'Empty response.' };

    const stripped = stripReasoning(text);
    const sources = stripped && stripped !== text ? [stripped, text] : [text];
    let firstObj = null;
    let lastError = 'No JSON object found in the response.';

    const consider = (candidate) => {
        const res = tryParse(candidate);
        if (!isObj(res.value)) {
            if (res.error && res.error !== 'empty') lastError = `Invalid JSON: ${res.error}`;
            return null;
        }
        if (!accept || accept(res.value)) return res.value;
        if (!firstObj) firstObj = res.value;
        return null;
    };

    for (const src of sources) {
        for (const m of src.matchAll(/```(?:json|JSON)?\s*([\s\S]*?)```/g)) {
            const hit = consider(m[1]);
            if (hit) return { value: hit, error: null };
        }
        const direct = consider(src);
        if (direct) return { value: direct, error: null };
        for (const span of balancedObjects(src)) {
            const hit = consider(span);
            if (hit) return { value: hit, error: null };
        }
    }
    if (firstObj) return { value: firstObj, error: null };
    return { value: null, error: lastError };
}
