/**
 * Off-screen NPC life (NPC roadmap step 4). Pure — no DOM / SillyTavern.
 *
 * NPCs with "Lives off-screen" on get a status (location, activity, mood, agenda progress) that a
 * batched LLM pass advances every N turns or X in-world hours while they are away. Each tick adds a
 * short log entry. Major events (lasting changes, form swaps along an existing link) are allowed and
 * flagged `offscreen` so the story can reveal them when the NPC turns up again.
 */

import { diffTimeHours } from '../time/clock.js';
import { addCurrentEntry, swapForm, ensureForms, reachableLinks } from './npc-forms.js';

export const LIFE_LOG_MAX = 8;
export const AGENDA_STATUSES = ['advance', 'stall', 'complete', 'setback'];

const clip = (s, n) => {
    const t = String(s || '').replace(/\s+/g, ' ').trim();
    return t.length > n ? `${t.slice(0, n - 1).trimEnd()}…` : t;
};

export function normalizeLife(l = {}) {
    return {
        enabled: Boolean(l.enabled),
        location: clip(l.location, 160),
        activity: clip(l.activity, 240),
        mood: clip(l.mood, 80),
        agendaProgress: clip(l.agendaProgress, 240),
        updatedSeq: Number(l.updatedSeq) || 0,
        updatedTime: String(l.updatedTime || ''),
        metSeq: Number(l.metSeq) || 0,
        log: (Array.isArray(l.log) ? l.log : []).slice(-LIFE_LOG_MAX).map(e => ({
            seq: Number(e?.seq) || 0,
            time: String(e?.time || ''),
            text: clip(e?.text, 300),
            major: Boolean(e?.major),
        })).filter(e => e.text),
    };
}

/** Log entries the story hasn't caught up with yet (since the NPC was last met on screen). */
export function unseenLog(rec) {
    const life = rec?.life;
    if (!life?.log?.length) return [];
    return life.log.filter(e => e.seq > (life.metSeq || 0));
}

/**
 * Is an off-screen tick due? N turns or X in-world hours, whichever comes first.
 * @param {object|null} clock last tick { seq, time }
 */
export function shouldRunLife(clock, { seq = 0, time = '', everyTurns = 10, everyHours = 12 } = {}) {
    if (!clock || typeof clock.seq !== 'number') return { due: false, needsAnchor: true, turns: 0, hours: 0 };
    const turns = Math.max(0, seq - clock.seq);
    const hours = clock.time && time ? diffTimeHours(clock.time, time) : null;
    if (everyTurns > 0 && turns >= everyTurns) return { due: true, reason: `${turns} turns passed`, turns, hours: hours ?? 0 };
    if (everyHours > 0 && hours !== null && hours >= everyHours) return { due: true, reason: `${Math.round(hours)} in-world hours passed`, turns, hours };
    return { due: false, turns, hours: hours ?? 0 };
}

/**
 * NPCs to simulate this tick: life on, not on screen now, not seen in the story since the last tick;
 * least recently updated first.
 * @param {Set<string>} skipKeys keys that are on screen or appeared during the window
 */
export function pickLifeCandidates(records = {}, { skipKeys = new Set(), batchSize = 4 } = {}) {
    return Object.entries(records || {})
        .filter(([k, r]) => r?.name && r.life?.enabled && !skipKeys.has(k))
        .sort((a, b) => (a[1].life.updatedSeq || 0) - (b[1].life.updatedSeq || 0))
        .slice(0, Math.max(1, batchSize))
        .map(([key, rec]) => ({ key, rec }));
}

export function buildLifeMessages({ candidates = [], world = {}, turns = 0, hours = 0, reports = [], others = [], userName = 'the player' }) {
    const npcs = candidates.map(({ rec }) => {
        const r = ensureForms(JSON.parse(JSON.stringify(rec)));
        return {
            name: r.name,
            role: clip(r.role, 160),
            personality: clip(r.personality, 300),
            agenda: clip(r.agenda, 240),
            usuallyAt: clip(r.whereToFind, 160),
            closeTo: (r.innerCircle || []).slice(0, 6),
            status: { location: r.life.location, activity: r.life.activity, mood: r.life.mood, agendaProgress: r.life.agendaProgress },
            recentLog: (r.life.log || []).slice(-3).map(e => e.text),
            current: (r.current || []).map(c => `${c.aspect}: ${c.text}`),
            possibleSwaps: reachableLinks(r).map(l => ({ toForm: r.forms.find(f => f.id === l.to)?.label, trigger: l.trigger })).filter(s => s.toForm),
        };
    });
    const span = [turns ? `${turns} story turns` : '', hours ? `about ${Math.round(hours)} in-world hours` : ''].filter(Boolean).join(' / ') || 'some time';
    const system = [
        'You simulate what NPCs do while they are OFF-SCREEN in an ongoing roleplay, so the world feels alive.',
        `Advance each listed NPC by ${span}. Stay true to their personality, agenda and relationships.`,
        'Most ticks are ordinary: work, errands, rest, scheming, small progress. Occasionally something bigger happens.',
        'NPCs may interact with each other if plausible. Do NOT involve the player character directly, and do not move anyone into the player\'s current scene.',
        'Major events are allowed but rare: a lasting change (injury, new ability, changed allegiance) or a form swap, ONLY via a listed possibleSwaps trigger that plausibly happened.',
        'Reply with JSON only:',
        '{"updates":[{"name":"exact name","location":"where now","activity":"what they are doing now","mood":"one or two words",',
        '"agenda":{"status":"advance|stall|setback|complete","progress":"one line","newAgenda":"only if complete"},',
        '"event":"one sentence for their log","changes":[{"aspect":"injury|outfit|condition|ability|alignment|agenda|other","text":"…","duration":"temporary|permanent"}],',
        '"swapForm":{"toForm":"form name","reason":"…"}}]}',
        'Omit "changes" and "swapForm" when nothing like that happened. One update per NPC.',
    ].join('\n');
    const user = [
        `Player: ${userName}. Player's scene: ${[world.location, world.time].filter(Boolean).join(', ') || 'unknown'}.`,
        reports.length ? `Recent world developments:\n${reports.map(r => `- ${clip(r, 300)}`).join('\n')}` : '',
        others.length ? `Other known people (context only): ${others.slice(0, 15).join(', ')}` : '',
        `NPCs to advance:\n${JSON.stringify(npcs, null, 1)}`,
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

/** Maps updates back to candidate keys; unknown names are dropped. */
export function parseLifeResponse(raw, candidates = []) {
    const obj = extractJson(raw);
    if (!obj || !Array.isArray(obj.updates)) return { ok: false, error: 'Off-screen life pass returned no updates.' };
    const names = (rec) => [rec.name, ...(rec.aliases || []), ...(rec.forms || []).map(f => f.name)].map(n => String(n || '').toLowerCase());
    const updates = [];
    for (const u of obj.updates) {
        const n = String(u?.name || '').toLowerCase().trim();
        const hit = candidates.find(({ rec }) => names(rec).includes(n));
        if (!hit || updates.some(x => x.key === hit.key)) continue;
        const status = AGENDA_STATUSES.includes(u?.agenda?.status) ? u.agenda.status : '';
        updates.push({
            key: hit.key,
            location: clip(u.location, 160),
            activity: clip(u.activity, 240),
            mood: clip(u.mood, 80),
            agenda: status ? { status, progress: clip(u.agenda.progress, 240), newAgenda: clip(u.agenda.newAgenda, 240) } : null,
            event: clip(u.event, 300),
            changes: (Array.isArray(u.changes) ? u.changes : []).slice(0, 3)
                .map(c => ({ aspect: String(c?.aspect || 'other'), text: clip(c?.text, 200), duration: c?.duration === 'permanent' ? 'permanent' : 'temporary' }))
                .filter(c => c.text),
            swapForm: u.swapForm?.toForm ? { toForm: String(u.swapForm.toForm), reason: clip(u.swapForm.reason, 200) } : null,
        });
    }
    return { ok: true, updates };
}

/**
 * Applies one NPC's tick. Mutates rec. Returns a short summary line.
 * Agenda completion replaces the agenda; lasting changes and swaps are flagged off-screen/major.
 */
export function applyLifeUpdate(rec, u, { seq = 0, time = '', source = 'system' } = {}) {
    rec.life = normalizeLife(rec.life);
    const life = rec.life;
    if (u.location) life.location = u.location;
    if (u.activity) life.activity = u.activity;
    if (u.mood) life.mood = u.mood;
    let major = false;
    const notes = [];
    if (u.agenda) {
        life.agendaProgress = u.agenda.progress || life.agendaProgress;
        if (u.agenda.status === 'complete' && u.agenda.newAgenda) {
            notes.push(`completed "${clip(rec.agenda, 80)}" → new agenda: ${u.agenda.newAgenda}`);
            rec.agenda = u.agenda.newAgenda;
            life.agendaProgress = '';
            major = true;
        }
    }
    for (const c of u.changes || []) {
        const ok = addCurrentEntry(rec, { ...c, offscreen: true, source }, seq);
        if (ok && c.duration === 'permanent') major = true;
    }
    if (u.swapForm) {
        const res = swapForm(rec, u.swapForm.toForm, { requireLink: true, reason: `Off-screen: ${u.swapForm.reason || ''}`.trim(), seq, source });
        if (res?.ok) {
            major = true;
            notes.push(`became ${rec.name}`);
        }
    }
    life.updatedSeq = seq;
    life.updatedTime = time;
    const text = u.event || [life.activity, life.location ? `at ${life.location}` : ''].filter(Boolean).join(' ');
    if (text || notes.length) {
        life.log.push({ seq, time, text: clip([text, ...notes].filter(Boolean).join(' — '), 300), major });
        life.log = life.log.slice(-LIFE_LOG_MAX);
    }
    return `${rec.name}: ${text || 'no change'}${major ? ' (major)' : ''}`;
}

/** Lines for the NPC's full dossier. */
export function formatLifeLines(rec, { present = false } = {}) {
    const life = rec?.life;
    if (!life?.enabled) return [];
    const lines = [];
    const unseen = unseenLog(rec);
    if (!present && (life.activity || life.location)) {
        lines.push(`Right now (off-screen): ${[life.activity, life.location ? `at ${life.location}` : '', life.mood ? `mood: ${life.mood}` : ''].filter(Boolean).join('; ')}`);
    }
    if (life.agendaProgress) lines.push(`Agenda progress: ${life.agendaProgress}`);
    if (unseen.length) {
        lines.push(`Since last seen on screen (reveal naturally if it comes up; the player doesn't know yet):\n${unseen.slice(-4).map(e => `- ${e.major ? '[major] ' : ''}${e.text}`).join('\n')}`);
    }
    return lines;
}

/** "(now: activity, at location)" suffix for stub lines. */
export function lifeStubSuffix(rec) {
    const life = rec?.life;
    if (!life?.enabled || !(life.activity || life.location)) return '';
    return ` (now: ${clip([life.activity, life.location ? `at ${life.location}` : ''].filter(Boolean).join(', '), 120)})`;
}
