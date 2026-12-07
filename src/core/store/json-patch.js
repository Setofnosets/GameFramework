/**
 * Pure RFC-6902 JSONPatch implementation + safe cloning & clamping helpers.
 * Zero DOM/SillyTavern dependencies — runs identically in Node/Vitest and browsers.
 */

export function deepClone(val) {
    if (val === null || typeof val !== 'object') return val;
    if (typeof structuredClone === 'function') {
        try { return structuredClone(val); } catch { /* fallback below */ }
    }
    if (Array.isArray(val)) return val.map(deepClone);
    const out = {};
    for (const k of Object.keys(val)) out[k] = deepClone(val[k]);
    return out;
}

export function clampNumber(val, min, max) {
    const n = Number(val);
    if (!Number.isFinite(n)) return min;
    return Math.min(max, Math.max(min, n));
}

export function decodePointer(path) {
    if (typeof path !== 'string') return null;
    if (path === '') return [];
    if (!path.startsWith('/')) return null;
    return path.slice(1).split('/').map(seg => seg.replace(/~1/g, '/').replace(/~0/g, '~'));
}

export function getByPointer(doc, path) {
    const tokens = decodePointer(path);
    if (!tokens) return undefined;
    let cur = doc;
    for (const t of tokens) {
        if (cur === null || typeof cur !== 'object') return undefined;
        cur = cur[t];
    }
    return cur;
}

function deepEqual(a, b) {
    if (a === b) return true;
    if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') return false;
    if (Array.isArray(a) !== Array.isArray(b)) return false;
    if (Array.isArray(a)) {
        if (a.length !== b.length) return false;
        return a.every((v, i) => deepEqual(v, b[i]));
    }
    const ka = Object.keys(a);
    const kb = Object.keys(b);
    if (ka.length !== kb.length) return false;
    return ka.every(k => Object.prototype.hasOwnProperty.call(b, k) && deepEqual(a[k], b[k]));
}

function resolveParent(root, tokens, createMissing = false) {
    if (!tokens || tokens.length === 0) return { parent: null, key: null };
    let cur = root;
    for (let i = 0; i < tokens.length - 1; i++) {
        const seg = tokens[i];
        if (cur === null || typeof cur !== 'object') return null;
        if (cur[seg] === undefined) {
            if (!createMissing) return null;
            cur[seg] = {};
        }
        cur = cur[seg];
    }
    if (cur === null || typeof cur !== 'object') return null;
    return { parent: cur, key: tokens[tokens.length - 1] };
}

/**
 * Applies an array of RFC-6902 JSONPatch operations immutably.
 * @param {any} inputDoc
 * @param {Array<{ op: string, path: string, value?: any, from?: string }>} ops
 * @returns {{ doc: any, applied: any[], errors: string[] }}
 */
export function applyPatch(inputDoc, ops) {
    let doc = deepClone(inputDoc);
    const applied = [];
    const errors = [];
    if (!Array.isArray(ops)) return { doc, applied, errors };

    for (let i = 0; i < ops.length; i++) {
        const entry = ops[i];
        if (!entry || typeof entry !== 'object') {
            errors.push(`Op #${i}: invalid operation object`);
            continue;
        }
        const { op, path } = entry;
        const tokens = decodePointer(path);
        if (!tokens) {
            errors.push(`Op #${i} (${op}): invalid JSON pointer "${path}"`);
            continue;
        }

        if (op === 'test') {
            const actual = getByPointer(doc, path);
            if (!deepEqual(actual, entry.value)) {
                errors.push(`Op #${i} (test): value mismatch at "${path}"`);
            } else {
                applied.push(entry);
            }
            continue;
        }

        if (op === 'add') {
            if (tokens.length === 0) {
                doc = deepClone(entry.value);
                applied.push(entry);
                continue;
            }
            const loc = resolveParent(doc, tokens, true);
            if (!loc) {
                errors.push(`Op #${i} (add): cannot resolve parent for "${path}"`);
                continue;
            }
            const { parent, key } = loc;
            if (Array.isArray(parent)) {
                if (key === '-') {
                    parent.push(deepClone(entry.value));
                } else {
                    const idx = Number(key);
                    if (!Number.isInteger(idx) || idx < 0 || idx > parent.length) {
                        errors.push(`Op #${i} (add): array index out of bounds "${key}"`);
                        continue;
                    }
                    parent.splice(idx, 0, deepClone(entry.value));
                }
            } else {
                parent[key] = deepClone(entry.value);
            }
            applied.push(entry);
            continue;
        }

        if (op === 'replace') {
            if (tokens.length === 0) {
                doc = deepClone(entry.value);
                applied.push(entry);
                continue;
            }
            const loc = resolveParent(doc, tokens, false);
            if (!loc) {
                errors.push(`Op #${i} (replace): path not found "${path}"`);
                continue;
            }
            const { parent, key } = loc;
            if (Array.isArray(parent)) {
                const idx = Number(key);
                if (!Number.isInteger(idx) || idx < 0 || idx >= parent.length) {
                    errors.push(`Op #${i} (replace): array index out of bounds "${key}"`);
                    continue;
                }
                parent[idx] = deepClone(entry.value);
            } else if (!Object.prototype.hasOwnProperty.call(parent, key)) {
                errors.push(`Op #${i} (replace): key "${key}" does not exist at "${path}"`);
                continue;
            } else {
                parent[key] = deepClone(entry.value);
            }
            applied.push(entry);
            continue;
        }

        if (op === 'remove') {
            if (tokens.length === 0) {
                errors.push(`Op #${i} (remove): cannot remove root document`);
                continue;
            }
            const loc = resolveParent(doc, tokens, false);
            if (!loc) {
                errors.push(`Op #${i} (remove): path not found "${path}"`);
                continue;
            }
            const { parent, key } = loc;
            if (Array.isArray(parent)) {
                const idx = Number(key);
                if (!Number.isInteger(idx) || idx < 0 || idx >= parent.length) {
                    errors.push(`Op #${i} (remove): array index out of bounds "${key}"`);
                    continue;
                }
                parent.splice(idx, 1);
            } else if (!Object.prototype.hasOwnProperty.call(parent, key)) {
                errors.push(`Op #${i} (remove): key "${key}" does not exist`);
                continue;
            } else {
                delete parent[key];
            }
            applied.push(entry);
            continue;
        }

        if (op === 'copy' || op === 'move') {
            const fromVal = getByPointer(doc, entry.from);
            if (fromVal === undefined) {
                errors.push(`Op #${i} (${op}): source "${entry.from}" not found`);
                continue;
            }
            if (op === 'move') {
                const rem = applyPatch(doc, [{ op: 'remove', path: entry.from }]);
                if (rem.errors.length) {
                    errors.push(...rem.errors);
                    continue;
                }
                doc = rem.doc;
            }
            const added = applyPatch(doc, [{ op: 'add', path, value: deepClone(fromVal) }]);
            if (added.errors.length) {
                errors.push(...added.errors);
                continue;
            }
            doc = added.doc;
            applied.push(entry);
            continue;
        }

        errors.push(`Op #${i}: unsupported op "${op}"`);
    }

    return { doc, applied, errors };
}
