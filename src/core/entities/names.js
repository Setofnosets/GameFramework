/**
 * Unified entity name resolver (ported cleanly from Megumin-Suite's proven whoIs algorithm).
 * Used across World State Cast, Bonds, NPC Registry, and Present Characters Bar.
 * Pure JS — zero DOM/SillyTavern dependencies.
 */

export function nameWords(s) {
    return String(s || '')
        .toLowerCase()
        .replace(/[’‘`´]/g, "'")
        .replace(/(\p{L})'s\b/gu, '$1')
        .replace(/[^\p{L}\p{N}]+/gu, ' ')
        .trim();
}

function formsOf(rec, { aliases = true } = {}) {
    const out = new Set();
    // Other forms' names count as aliases (Claire Lachesis is still found as "Claire Atropos").
    const formNames = aliases && Array.isArray(rec?.forms)
        ? rec.forms.flatMap(f => [f?.name, ...(Array.isArray(f?.aliases) ? f.aliases : [])])
        : [];
    for (const raw of [rec && rec.name, ...((aliases && rec && rec.aliases) || []), ...formNames]) {
        const s = String(raw || '');
        const parenMatches = (s.match(/\(([^)]+)\)/g) || []).map(x => x.slice(1, -1));
        for (const f of [s, s.replace(/\([^)]*\)/g, ' '), ...parenMatches]) {
            const w = nameWords(f);
            if (w) out.add(w);
        }
    }
    return [...out];
}

function prefixOf(a, b) {
    const [short, long] = a.length <= b.length ? [a, b] : [b, a];
    return short.length > 2 && short !== long && long.startsWith(short + ' ');
}

function surnameOf(name) {
    const w = nameWords(String(name || '').replace(/\([^)]*\)/g, ' ')).split(' ').filter(Boolean);
    const last = w.length >= 2 ? w[w.length - 1] : '';
    return last.length > 2 ? last : '';
}

function only(hits) {
    const u = [...new Set(hits)];
    return u.length === 1 ? u[0] : u.length ? undefined : null;
}

/**
 * Resolves a character name against `people` ({ key: { name, aliases? } }).
 * Returns matching key, or null if unmatched or ambiguous.
 */
export function whoIs(people, name, opts = {}) {
    const n = nameWords(name);
    if (!n || !people) return null;
    const entries = Object.entries(people).filter(([, r]) => r && r.name);
    const forms = entries.map(([k, r]) => [k, formsOf(r), formsOf(r, { aliases: false })]);
    const steps = [
        () => forms.filter(([, f]) => f.includes(n)).map(([k]) => k),
        () => forms
            .filter(([, f, own]) => f.some(x => prefixOf(x, n) && (n.length < x.length || own.includes(x))))
            .map(([k]) => k),
        () => !opts.nickname || n.length < 3 || n.includes(' ')
            ? []
            : entries.filter(([, r]) => {
                const first = nameWords(r.name).split(' ')[0];
                return first !== n && first.startsWith(n);
            }).map(([k]) => k),
    ];
    for (const step of opts.exactOnly ? steps.slice(0, 1) : steps) {
        const hit = only(step());
        if (hit === undefined) return null;
        if (hit) return hit;
    }
    return null;
}

/**
 * Returns keys of all characters mentioned in `text`.
 */
export function namedIn(text, people) {
    const t = ` ${nameWords(text)} `;
    if (t.length <= 2) return [];
    const entries = Object.entries(people || {}).filter(([, r]) => r && r.name);
    const surnames = {};
    for (const [k, r] of entries) {
        const sn = surnameOf(r.name);
        if (sn) (surnames[sn] = surnames[sn] || []).push(k);
    }
    const out = [];
    for (const [k, r] of entries) {
        const names = new Set();
        for (const f of formsOf(r)) {
            if (f.length > 1) names.add(f);
            const first = f.split(' ')[0];
            if (first.length > 2) names.add(first);
        }
        const sn = surnameOf(r.name);
        if (sn && surnames[sn].length === 1) names.add(sn);
        if ([...names].some(x => t.includes(` ${x} `))) out.push(k);
    }
    return out;
}

export function looksLikeName(name) {
    const s = String(name || '').replace(/\([^)]*\)/g, ' ').trim();
    if (!s) return false;
    if (/\p{L}['’]s\s+\S/u.test(s)) return false;
    return s.split(/\s+/).filter(Boolean).length <= 4;
}

/**
 * Deduplicated canonical name list across modules (scene cast first, then most recently seen).
 */
export function knownNameList(sources, { first = [], cap = 30 } = {}) {
    const people = {};
    let n = 0;
    for (const s of sources || []) {
        if (!s || !String(s.name || '').trim() || !looksLikeName(s.name)) continue;
        const k = whoIs(people, s.name)
            || [s.name, ...(s.aliases || [])].map(a => whoIs(people, a, { exactOnly: true })).find(Boolean);
        if (k) {
            const rec = people[k];
            if ((s.seen || 0) > (rec.seen || 0)) rec.seen = s.seen;
            const set = new Set(rec.aliases || []);
            if (s.name !== rec.name) set.add(s.name);
            for (const a of s.aliases || []) set.add(a);
            rec.aliases = [...set];
        } else {
            people[`p_${n++}`] = {
                name: String(s.name).trim(),
                aliases: [...(s.aliases || [])],
                seen: s.seen || 0,
            };
        }
    }

    const firstKeys = new Set();
    for (const f of first || []) {
        const k = whoIs(people, f);
        if (k) firstKeys.add(k);
    }

    const ordered = [
        ...[...firstKeys].map(k => people[k]),
        ...Object.entries(people)
            .filter(([k]) => !firstKeys.has(k))
            .map(([, v]) => v)
            .sort((a, b) => (b.seen || 0) - (a.seen || 0)),
    ];

    return ordered.slice(0, cap).map(p => p.name);
}
