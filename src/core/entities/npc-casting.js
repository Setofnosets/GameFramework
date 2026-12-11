/**
 * NPC context casting (NPC roadmap step 3). Pure — no DOM / SillyTavern.
 *
 * Each NPC has an injection state:
 *   pinned → always injected in full
 *   auto   → eligible: on-screen NPCs first, then the casting director's picks, then the local scorer
 *   off    → never injected (not even as a stub)
 * Auto NPCs that don't get a full slot appear as one-line stubs (name — role; hook) so the story
 * can still reference them.
 */

export const INJECTION_STATES = ['auto', 'pinned', 'off'];

export function normalizeInjection(v) {
    return INJECTION_STATES.includes(v) ? v : 'auto';
}

function lower(s) {
    return String(s || '').toLowerCase().trim();
}

function firstClause(text, max = 110) {
    const s = String(text || '').replace(/\s+/g, ' ').trim();
    if (!s) return '';
    const cut = s.split(/(?<=[.;!?])\s/)[0];
    return cut.length > max ? `${cut.slice(0, max - 1).trimEnd()}…` : cut;
}

/** All names an NPC answers to (current name, aliases, other forms). */
export function npcNames(rec) {
    const out = [rec?.name, ...(rec?.aliases || [])];
    for (const f of rec?.forms || []) out.push(f.name, ...(f.aliases || []));
    return [...new Set(out.map(lower).filter(Boolean))];
}

export function isNpcPresent(rec, presentLower) {
    return npcNames(rec).some(n => presentLower.has(n));
}

/** One-line roster entry: "Name — role; hook". */
export function stubLine(rec) {
    const role = firstClause(rec.role, 80);
    const hook = firstClause(rec.hook) || firstClause(rec.agenda) || firstClause(rec.whereToFind);
    const bits = [role, hook && hook !== role ? hook : ''].filter(Boolean).join('; ');
    return `- ${rec.name}${bits ? ` — ${bits}` : ''}`;
}

/** Location + who is on screen; a change means the casting director should look again. */
export function sceneSignature(world = {}, presentNames = []) {
    const loc = lower(world?.location);
    const names = [...new Set((presentNames || []).map(lower).filter(Boolean))].sort();
    return `${loc}|${names.join(',')}`;
}

/**
 * Should the casting director run now?
 * @param {object} casting stored selection { seq, sceneSig }
 */
export function shouldRunCasting(casting, { seq = 0, sceneSig = '', everyTurns = 4, onSceneChange = true, autoCount = 0, freeSlots = 0 } = {}) {
    if (autoCount <= freeSlots) return { due: false, reason: 'everyone fits' };
    if (!casting || typeof casting.seq !== 'number') return { due: true, reason: 'first run' };
    if (onSceneChange && sceneSig && casting.sceneSig !== sceneSig) return { due: true, reason: 'scene changed' };
    if (everyTurns > 0 && seq - (casting.seq || 0) >= everyTurns) return { due: true, reason: `${everyTurns} turns passed` };
    return { due: false, reason: '' };
}

/**
 * Decide who is injected in full and who as a stub.
 * @param {object} records npc records keyed by id
 * @param {object} opts
 * @param {Function} opts.score (records, keys) => [{ key, score }] local relevance scorer
 * @returns {{ full: Array<{key, rec, why}>, stubs: Array<{key, rec}> }}
 */
export function planNpcInjection(records = {}, {
    presentNames = [],
    limit = 3,
    maxStubs = 10,
    casting = null,
    score = null,
} = {}) {
    const presentLower = new Set((presentNames || []).map(lower).filter(Boolean));
    const entries = Object.entries(records || {}).filter(([, r]) => r && r.name && !r.imageOnly);
    const full = [];
    const taken = new Set();
    const take = (key, rec, why) => {
        if (taken.has(key)) return;
        taken.add(key);
        full.push({ key, rec, why });
    };

    // Pinned and on-screen NPCs always get full entries, even beyond the limit.
    for (const [key, rec] of entries) {
        const state = normalizeInjection(rec.injection);
        if (state === 'pinned') take(key, rec, 'pinned');
    }
    for (const [key, rec] of entries) {
        if (normalizeInjection(rec.injection) === 'auto' && isNpcPresent(rec, presentLower)) take(key, rec, 'on screen');
    }

    const autoLeft = entries.filter(([key, rec]) => !taken.has(key) && normalizeInjection(rec.injection) === 'auto');
    const scored = typeof score === 'function' ? score(Object.fromEntries(autoLeft), autoLeft.map(([k]) => k)) : [];
    const scoreOf = new Map(scored.map(s => [s.key, s.score]));

    let free = Math.max(0, limit - full.length);
    // Casting director's picks, in its order.
    for (const pick of casting?.selected || []) {
        if (free <= 0) break;
        const hit = autoLeft.find(([k]) => k === pick.key);
        if (hit && !taken.has(hit[0])) {
            take(hit[0], hit[1], pick.why ? `cast: ${pick.why}` : 'cast');
            free--;
        }
    }
    // Local scorer fills whatever is left (only NPCs with some relevance).
    const byScore = [...autoLeft].sort((a, b) => ((scoreOf.get(b[0]) || 0) - (scoreOf.get(a[0]) || 0))
        || ((b[1].lastSeenSeq || 0) - (a[1].lastSeenSeq || 0)));
    for (const [key, rec] of byScore) {
        if (free <= 0) break;
        if (taken.has(key) || !(scoreOf.get(key) > 0)) continue;
        take(key, rec, 'relevant');
        free--;
    }

    const stubs = byScore.filter(([key]) => !taken.has(key)).slice(0, Math.max(0, maxStubs)).map(([key, rec]) => ({ key, rec }));
    return { full, stubs };
}

/** Prompt for the casting director: pick up to `slots` NPCs who belong in the next scene's context. */
export function buildCastingMessages({ candidates = [], slots = 3, scene = {}, recentText = '', alreadyIn = [], userName = 'the player' }) {
    const roster = candidates.map(({ rec }) => {
        const now = (rec.current || []).map(c => c.text).join('; ');
        return [
            `- ${rec.name}${rec.aliases?.length ? ` (aka ${rec.aliases.join(', ')})` : ''}`,
            rec.role ? `  role: ${firstClause(rec.role, 120)}` : '',
            rec.hook ? `  hook: ${firstClause(rec.hook, 160)}` : '',
            rec.whereToFind ? `  usually at: ${firstClause(rec.whereToFind, 120)}` : '',
            rec.agenda ? `  agenda: ${firstClause(rec.agenda, 160)}` : '',
            rec.innerCircle?.length ? `  close to: ${rec.innerCircle.slice(0, 5).join(', ')}` : '',
            now ? `  now: ${now}` : '',
        ].filter(Boolean).join('\n');
    }).join('\n');
    const system = [
        'You are the casting director for an ongoing roleplay. You do not write story.',
        `Choose up to ${slots} NPCs from the roster whose full dossiers the storyteller should have for the NEXT reply:`,
        'people who are about to appear, are being discussed or sought, are tied to the current location, or whose agenda is likely to intrude.',
        'Prefer fewer, clearly relevant picks over filling every slot. Never invent names.',
        'Reply with JSON only: {"cast":[{"name":"exact roster name","why":"under 12 words"}],"note":"optional one line"}',
    ].join('\n');
    const user = [
        `Scene: ${[scene.location ? `location ${scene.location}` : '', scene.time ? `time ${scene.time}` : ''].filter(Boolean).join(', ') || 'unknown'}`,
        alreadyIn.length ? `Already in context (do not pick): ${alreadyIn.join(', ')}` : '',
        `Player: ${userName}`,
        recentText ? `Recent story:\n${String(recentText).slice(-3500)}` : '',
        `Roster:\n${roster}`,
    ].filter(Boolean).join('\n\n');
    return [
        { role: 'system', content: system },
        { role: 'user', content: user },
    ];
}

function extractJson(raw) {
    const s = String(raw || '').replace(/```(?:json)?/gi, '').trim();
    const start = s.indexOf('{');
    const end = s.lastIndexOf('}');
    if (start === -1 || end <= start) return null;
    try {
        return JSON.parse(s.slice(start, end + 1).replace(/,\s*([}\]])/g, '$1'));
    } catch {
        return null;
    }
}

/** Maps the director's names back to record keys; unknown names are dropped. */
export function parseCastingResponse(raw, candidates = [], slots = 3) {
    const obj = extractJson(raw);
    if (!obj || !Array.isArray(obj.cast)) return { ok: false, error: 'Casting director returned no cast list.' };
    const selected = [];
    for (const item of obj.cast) {
        const name = lower(typeof item === 'string' ? item : item?.name);
        if (!name) continue;
        const hit = candidates.find(({ rec }) => npcNames(rec).includes(name));
        if (hit && !selected.some(s => s.key === hit.key)) {
            selected.push({ key: hit.key, why: String(item?.why || '').slice(0, 120) });
        }
        if (selected.length >= slots) break;
    }
    return { ok: true, selected, note: String(obj.note || '').slice(0, 200) };
}
