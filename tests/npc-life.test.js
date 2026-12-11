import { describe, it, expect, vi, beforeEach } from 'vitest';

const llmQueue = [];
const fakeChat = [];
vi.mock('../src/host/st.js', () => ({
    getContext: () => ({ chatId: 'chat-1', chat: fakeChat }),
    sendLlmRequest: vi.fn(async () => llmQueue.shift() ?? ''),
    name1: 'Alex',
}));

import {
    normalizeLife,
    shouldRunLife,
    pickLifeCandidates,
    buildLifeMessages,
    parseLifeResponse,
    applyLifeUpdate,
    formatLifeLines,
    unseenLog,
    lifeStubSuffix,
} from '../src/core/entities/npc-life.js';
import { addForm, ensureForms } from '../src/core/entities/npc-forms.js';
import { npcsModule, createNpcRecord, exportPortableNpcs, importPortableNpcs } from '../src/modules/npcs.js';
import { createOffscreenLife, recentlySeenKeys } from '../src/host/offscreen-life.js';

function bank() {
    const claire = createNpcRecord({ name: 'Claire Atropos', role: 'COO', agenda: 'Expand the program', life: { enabled: true, updatedSeq: 5 } });
    ensureForms(claire);
    addForm(claire, { id: 'lach', label: 'Claire Lachesis', name: 'Claire Lachesis', role: 'Superhero' },
        { from: claire.activeFormId, trigger: 'Converted by the program', direction: 'one_way' });
    return {
        records: {
            claire,
            vaiva: createNpcRecord({ name: 'Vaiva', role: 'Heir', aliases: ['Colorgarde'], life: { enabled: true, updatedSeq: 2 } }),
            noah: createNpcRecord({ name: 'Noah', role: 'CEO', life: { enabled: true, updatedSeq: 1 } }),
            mara: createNpcRecord({ name: 'Mara', role: 'Smith' }),
        },
        ignoredNames: [],
        casting: null,
        lifeClock: null,
    };
}

describe('npc-life core', () => {
    it('is due after N turns or X in-world hours, whichever first; anchors first', () => {
        expect(shouldRunLife(null, { seq: 3 }).needsAnchor).toBe(true);
        const clock = { seq: 10, time: 'Day 1, 8:00 AM' };
        expect(shouldRunLife(clock, { seq: 15, time: 'Day 1, 9:00 AM', everyTurns: 10, everyHours: 12 }).due).toBe(false);
        expect(shouldRunLife(clock, { seq: 20, time: 'Day 1, 9:00 AM', everyTurns: 10, everyHours: 12 }).reason).toBe('10 turns passed');
        const byTime = shouldRunLife(clock, { seq: 12, time: 'Day 1, 10:00 PM', everyTurns: 10, everyHours: 12 });
        expect(byTime).toMatchObject({ due: true, reason: '14 in-world hours passed' });
        expect(shouldRunLife(clock, { seq: 99, everyTurns: 0, everyHours: 12 }).due).toBe(false);
    });

    it('picks opted-in, unseen NPCs, least recently updated first', () => {
        const r = bank().records;
        expect(pickLifeCandidates(r, { batchSize: 2 }).map(c => c.key)).toEqual(['noah', 'vaiva']);
        expect(pickLifeCandidates(r, { skipKeys: new Set(['noah']), batchSize: 5 }).map(c => c.key)).toEqual(['vaiva', 'claire']);
    });

    it('builds a batched prompt with swaps and maps names/aliases back', () => {
        const r = bank().records;
        const cands = pickLifeCandidates(r, { batchSize: 3 });
        const msgs = buildLifeMessages({ candidates: cands, world: { location: 'Docks' }, turns: 10, reports: ['Riots downtown'] });
        expect(msgs[0].content).toMatch(/10 story turns/);
        expect(msgs[1].content).toMatch(/Riots downtown/);
        expect(msgs[1].content).toMatch(/"toForm": "Claire Lachesis"/);
        const parsed = parseLifeResponse(JSON.stringify({ updates: [
            { name: 'colorgarde', location: 'Rooftops', activity: 'Patrolling', agenda: { status: 'advance', progress: 'Found a lead' } },
            { name: 'Stranger', activity: 'x' },
            { name: 'Noah', activity: 'Board meeting', agenda: { status: 'bogus' }, changes: [{ aspect: 'injury', text: 'Sprained wrist', duration: 'permanent' }, { text: '' }] },
        ] }), cands);
        expect(parsed.updates.map(u => u.key)).toEqual(['vaiva', 'noah']);
        expect(parsed.updates[1].agenda).toBe(null);
        expect(parsed.updates[1].changes).toHaveLength(1);
        expect(parseLifeResponse('nope', cands).ok).toBe(false);
    });

    it('applies status, agenda completion, flagged changes and linked swaps', () => {
        const rec = bank().records.claire;
        const line = applyLifeUpdate(rec, {
            location: 'Clarity lab', activity: 'Overseeing a conversion', mood: 'smug',
            agenda: { status: 'complete', progress: 'Program doubled', newAgenda: 'Take over PetraByte' },
            event: 'Doubled the program\'s output.',
            changes: [{ aspect: 'ability', text: 'Commands converted beasts', duration: 'permanent' }],
        }, { seq: 20, time: 'Day 2' });
        expect(line).toMatch(/\(major\)/);
        expect(rec.agenda).toBe('Take over PetraByte');
        expect(rec.current[0]).toMatchObject({ text: 'Commands converted beasts', offscreen: true });
        expect(rec.life).toMatchObject({ location: 'Clarity lab', updatedSeq: 20, updatedTime: 'Day 2' });
        expect(rec.life.log.at(-1)).toMatchObject({ major: true, seq: 20 });

        applyLifeUpdate(rec, { swapForm: { toForm: 'Claire Lachesis', reason: 'Caught by Vaiva' } }, { seq: 30 });
        expect(rec.name).toBe('Claire Lachesis');
        applyLifeUpdate(rec, { swapForm: { toForm: 'Claire Atropos' } }, { seq: 31 });
        expect(rec.name).toBe('Claire Lachesis');
    });

    it('formats dossier lines, unseen events and stub suffix', () => {
        const rec = bank().records.vaiva;
        applyLifeUpdate(rec, { location: 'Rooftops', activity: 'Patrolling', event: 'Tailed a Clarity van.' }, { seq: 8 });
        expect(unseenLog(rec)).toHaveLength(1);
        const lines = formatLifeLines(rec).join('\n');
        expect(lines).toMatch(/Right now \(off-screen\): Patrolling; at Rooftops/);
        expect(lines).toMatch(/Since last seen on screen[\s\S]*Tailed a Clarity van/);
        expect(formatLifeLines(rec, { present: true }).join('\n')).not.toMatch(/Right now/);
        expect(lifeStubSuffix(rec)).toBe(' (now: Patrolling, at Rooftops)');
        rec.life.metSeq = 8;
        expect(unseenLog(rec)).toHaveLength(0);
        expect(normalizeLife({ log: Array.from({ length: 12 }, (_, i) => ({ seq: i, text: `e${i}` })) }).log).toHaveLength(8);
    });
});

describe('npcs module life deltas', () => {
    it('ticks are user/system only, undo restores everything, clock advances', () => {
        const tick = { lifeTick: { seq: 12, time: 'Day 1', updates: [{ key: 'vaiva', activity: 'Training', changes: [{ aspect: 'injury', text: 'Bruised', duration: 'temporary' }] }, { key: 'mara', activity: 'x' }] } };
        expect(npcsModule.apply(bank(), tick, { source: 'clerk' }).state.lifeClock).toBe(null);
        let s = npcsModule.apply(bank(), tick, { source: 'user' }).state;
        expect(s.lifeClock).toEqual({ seq: 12, time: 'Day 1' });
        expect(s.records.vaiva.life.activity).toBe('Training');
        expect(s.records.mara.life).toBeUndefined();
        const hid = s.records.vaiva.history.at(-1).id;
        s = npcsModule.apply(s, { undo: { key: 'vaiva', historyId: hid } }, { source: 'user' }).state;
        expect(s.records.vaiva.life.activity).toBe('');
        expect(s.records.vaiva.current || []).toHaveLength(0);
    });

    it('setLife toggles and edits; lifeMet clears unseen; export keeps life; prompt shows it', () => {
        let s = npcsModule.apply(bank(), { setLife: [{ key: 'mara', enabled: true, activity: 'Forging' }] }, { source: 'user', seq: 4 }).state;
        expect(s.records.mara.life).toMatchObject({ enabled: true, activity: 'Forging', metSeq: 4 });
        s = npcsModule.apply(s, { lifeTick: { seq: 9, updates: [{ key: 'mara', event: 'Sold a cursed blade.' }] } }, { source: 'system' }).state;
        const p = npcsModule.projectForPrompt(s, { config: { npcs: { injectionLimit: 3 } }, recentText: 'Mara' });
        expect(p.fullText).toMatch(/Since last seen on screen[\s\S]*Sold a cursed blade/);
        s = npcsModule.apply(s, { lifeMet: [{ key: 'mara', seq: 10 }] }, { source: 'user' }).state;
        expect(npcsModule.projectForPrompt(s, { config: { npcs: { injectionLimit: 3 } }, recentText: 'Mara' }).fullText).not.toMatch(/Since last seen/);
        const back = Object.values(importPortableNpcs(exportPortableNpcs(s.records), { mode: 'replace' }).records).find(r => r.name === 'Mara');
        expect(back.life.log[0].text).toBe('Sold a cursed blade.');
    });
});

describe('off-screen life runner', () => {
    let npcs;
    let cfg;
    let world;
    const store = {
        getState: (m) => (m === 'npcs' ? npcs : m === 'world' ? world : m === 'worldProgression' ? { reports: [{ summary: 'A blackout hit the east side.' }] } : {}),
        recordUserEdit: (_m, { delta }) => { npcs = npcsModule.apply(npcs, delta, { source: 'user', seq: 99 }).state; return { id: 'e' }; },
    };
    const setSeq = (n) => { fakeChat.length = 0; fakeChat.push({ mes: 'x', extra: { gf_seq: n } }); };

    beforeEach(() => {
        npcs = bank();
        world = { time: 'Day 1, 8:00 AM', location: 'Docks', cast: { m: { name: 'Mara', presence: 'present', lastSeenSeq: 3 } } };
        cfg = { enabled: true, modules: { npcs: true }, npcs: { life: { enabled: true, everyTurns: 5, everyHours: 0, batchSize: 2 } }, workers: {} };
        llmQueue.length = 0;
        setSeq(3);
    });

    it('anchors, waits, skips NPCs seen in the window, then advances the rest', async () => {
        const life = createOffscreenLife({ store, getConfig: () => cfg });
        expect((await life.maybeRun()).skipped).toBe('clock anchored');
        expect(npcs.lifeClock.seq).toBe(3);
        setSeq(6);
        expect((await life.maybeRun()).skipped).toBe('not due');
        setSeq(8);
        world.cast.n = { name: 'Noah', presence: 'offscreen', lastSeenSeq: 7 };
        expect([...recentlySeenKeys(npcs.records, world, 3)].sort()).toEqual(['mara', 'noah']);
        llmQueue.push('{"updates":[{"name":"Vaiva","activity":"Hunting","location":"Rooftops","event":"Spotted a Clarity van."},{"name":"Claire Atropos","activity":"Plotting"}]}');
        const res = await life.maybeRun();
        expect(res).toMatchObject({ ok: true, reason: '5 turns passed' });
        expect(npcs.records.vaiva.life.log.at(-1).text).toBe('Spotted a Clarity van.');
        expect(npcs.records.noah.life.activity).toBe('');
        expect(npcs.lifeClock.seq).toBe(8);
    });

    it('is off unless enabled or forced, and marks events met after a full on-screen pass', async () => {
        cfg.npcs.life.enabled = false;
        const life = createOffscreenLife({ store, getConfig: () => cfg });
        expect((await life.maybeRun()).skipped).toBe('off-screen life off');
        llmQueue.push('{"updates":[{"name":"Noah","event":"Fired a manager."}]}');
        expect((await life.maybeRun({ force: true })).ok).toBe(true);
        expect(unseenLog(npcs.records.noah)).toHaveLength(1);
        world.cast.n = { name: 'Noah', presence: 'present', lastSeenSeq: 4 };
        expect(life.markMet()).toEqual([]);
        expect(life.markMet()).toEqual(['noah']);
        expect(unseenLog(npcs.records.noah)).toHaveLength(0);
    });
});
