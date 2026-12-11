import { describe, it, expect, vi, beforeEach } from 'vitest';

const llmQueue = [];
const fakeChat = [];
vi.mock('../src/host/st.js', () => ({
    getContext: () => ({ chatId: 'chat-1', chat: fakeChat }),
    sendLlmRequest: vi.fn(async () => llmQueue.shift() ?? ''),
    name1: 'Alex',
}));

import {
    planNpcInjection,
    stubLine,
    sceneSignature,
    shouldRunCasting,
    buildCastingMessages,
    parseCastingResponse,
    normalizeInjection,
} from '../src/core/entities/npc-casting.js';
import { npcsModule, createNpcRecord, exportPortableNpcs, importPortableNpcs } from '../src/modules/npcs.js';
import { createCastingDirector, currentTurnSeq } from '../src/host/casting-director.js';
import { draftToNpcInput } from '../src/host/card-importer.js';

function bank() {
    const mk = (name, extra = {}) => createNpcRecord({ name, ...extra });
    return {
        records: {
            claire: mk('Claire Atropos', { role: 'COO of Clarity Inc.', agenda: 'Expand the Beast Conversion Program. Then more.', whereToFind: 'Clarity Tower' }),
            vaiva: mk('Vaiva', { role: 'Heir to PetraByte', aliases: ['Colorgarde'], hook: 'Hunting Clarity agents at night' }),
            noah: mk('Noah Atropos', { role: 'CEO of Clarity Inc.' }),
            mara: mk('Mara', { role: 'Dockside smith', injection: 'pinned' }),
            ghost: mk('Ghost', { role: 'Rumour', injection: 'off' }),
        },
        ignoredNames: [],
        casting: null,
    };
}

const scoreByText = (text) => (records) => Object.entries(records).map(([key, r]) => ({ key, score: text.toLowerCase().includes(r.name.split(' ')[0].toLowerCase()) ? 10 : 0 }));

describe('planNpcInjection', () => {
    it('pins, puts on-screen NPCs (by alias) in full, stubs the rest and drops Off', () => {
        const plan = planNpcInjection(bank().records, { presentNames: ['Colorgarde'], limit: 3, maxStubs: 10, score: scoreByText('') });
        expect(plan.full.map(f => [f.key, f.why])).toEqual([['mara', 'pinned'], ['vaiva', 'on screen']]);
        expect(plan.stubs.map(s => s.key).sort()).toEqual(['claire', 'noah']);
        expect([...plan.full, ...plan.stubs].some(x => x.key === 'ghost')).toBe(false);
    });

    it('fills free slots with casting picks first, then relevance; respects the limit and stub cap', () => {
        const casting = { selected: [{ key: 'noah', why: 'board meeting' }, { key: 'ghost' }], seq: 3 };
        const plan = planNpcInjection(bank().records, { limit: 3, maxStubs: 1, casting, score: scoreByText('Claire laughs.') });
        expect(plan.full.map(f => f.key)).toEqual(['mara', 'noah', 'claire']);
        expect(plan.full[1].why).toBe('cast: board meeting');
        expect(plan.stubs.map(s => s.key)).toEqual(['vaiva']);
    });

    it('always includes pinned and on-screen NPCs even beyond the limit', () => {
        const plan = planNpcInjection(bank().records, { presentNames: ['Claire Atropos', 'Noah Atropos'], limit: 1, score: scoreByText('') });
        expect(plan.full.map(f => f.key)).toEqual(['mara', 'claire', 'noah']);
    });

    it('formats stubs as name — role; hook (falls back to agenda)', () => {
        const r = bank().records;
        expect(stubLine(r.vaiva)).toBe('- Vaiva — Heir to PetraByte; Hunting Clarity agents at night');
        expect(stubLine(r.claire)).toBe('- Claire Atropos — COO of Clarity Inc.; Expand the Beast Conversion Program.');
    });
});

describe('casting director logic', () => {
    it('runs on first use, scene change or after N turns, and never when everyone fits', () => {
        const sig = sceneSignature({ location: 'Clarity Tower' }, ['Vaiva']);
        expect(sig).toBe('clarity tower|vaiva');
        expect(shouldRunCasting(null, { autoCount: 4, freeSlots: 2 }).due).toBe(true);
        expect(shouldRunCasting(null, { autoCount: 2, freeSlots: 2 }).due).toBe(false);
        const c = { seq: 10, sceneSig: sig };
        expect(shouldRunCasting(c, { seq: 12, sceneSig: sig, everyTurns: 4, autoCount: 5, freeSlots: 1 }).due).toBe(false);
        expect(shouldRunCasting(c, { seq: 14, sceneSig: sig, everyTurns: 4, autoCount: 5, freeSlots: 1 }).reason).toBe('4 turns passed');
        expect(shouldRunCasting(c, { seq: 11, sceneSig: 'docks|', autoCount: 5, freeSlots: 1 }).reason).toBe('scene changed');
        expect(shouldRunCasting(c, { seq: 11, sceneSig: 'docks|', onSceneChange: false, autoCount: 5, freeSlots: 1 }).due).toBe(false);
    });

    it('builds a roster prompt and maps names / aliases back to keys', () => {
        const r = bank().records;
        const candidates = ['claire', 'vaiva', 'noah'].map(key => ({ key, rec: r[key] }));
        const msgs = buildCastingMessages({ candidates, slots: 2, scene: { location: 'Docks' }, alreadyIn: ['Mara'] });
        expect(msgs[0].content).toMatch(/up to 2 NPCs/);
        expect(msgs[1].content).toMatch(/aka Colorgarde/);
        expect(msgs[1].content).toMatch(/do not pick\): Mara/);
        const parsed = parseCastingResponse('```json\n{"cast":[{"name":"colorgarde","why":"seen nearby"},{"name":"Nobody"},{"name":"Noah Atropos"},{"name":"Claire Atropos"}],}\n```', candidates, 2);
        expect(parsed.selected).toEqual([{ key: 'vaiva', why: 'seen nearby' }, { key: 'noah', why: '' }]);
        expect(parseCastingResponse('no idea', candidates).ok).toBe(false);
    });
});

describe('npcs module', () => {
    it('setInjection / setCasting are user-or-system only', () => {
        let s = npcsModule.apply(bank(), { setInjection: [{ key: 'claire', state: 'pinned' }] }, { source: 'clerk' }).state;
        expect(s.records.claire.injection).toBe('auto');
        s = npcsModule.apply(s, { setInjection: [{ key: 'claire', state: 'pinned' }] }, { source: 'user' }).state;
        expect(s.records.claire.injection).toBe('pinned');
        s = npcsModule.apply(s, { setCasting: { selected: [{ key: 'noah' }, { key: 'missing' }], seq: 5 } }, { source: 'clerk' }).state;
        expect(s.casting).toBe(null);
        s = npcsModule.apply(s, { setCasting: { selected: [{ key: 'noah', why: 'x' }, { key: 'missing' }], seq: 5, sceneSig: 'a|' } }, { source: 'user' }).state;
        expect(s.casting).toMatchObject({ selected: [{ key: 'noah', why: 'x' }], seq: 5, sceneSig: 'a|' });
        expect(normalizeInjection('weird')).toBe('auto');
    });

    it('projects full dossiers plus a stub roster, using the casting pick only when enabled', () => {
        const s = { ...bank(), casting: { selected: [{ key: 'noah', why: 'meeting' }], seq: 1 } };
        const off = npcsModule.projectForPrompt(s, { config: { npcs: { injectionLimit: 2 } }, recentText: 'Claire smiles.' });
        expect(off.plan.full.map(f => f.key)).toEqual(['mara', 'claire']);
        const on = npcsModule.projectForPrompt(s, { config: { npcs: { injectionLimit: 2, casting: { enabled: true } } }, recentText: 'Claire smiles.' });
        expect(on.plan.full.map(f => f.key)).toEqual(['mara', 'noah']);
        expect(on.fullText).toMatch(/<NPC name="Noah Atropos"/);
        expect(on.fullText).toMatch(/<Other_Known_NPCs[^>]*>\n- (Claire|Vaiva)/);
        expect(on.fullText).not.toMatch(/Ghost/);
        expect(on.fullText).not.toMatch(/Roster Hook:/);
        const manual = npcsModule.projectForPrompt({ ...s, casting: { ...s.casting, manual: true } }, { config: { npcs: { injectionLimit: 2 } }, recentText: 'Claire smiles.' });
        expect(manual.plan.full.map(f => f.key)).toEqual(['mara', 'noah']);
    });

    it('keeps hook and injection through export/import, and fit hooks become roster hooks', () => {
        const back = importPortableNpcs(exportPortableNpcs(bank().records), { mode: 'replace' }).records;
        const vaiva = Object.values(back).find(r => r.name === 'Vaiva');
        expect(vaiva.hook).toMatch(/Hunting Clarity/);
        expect(Object.values(back).find(r => r.name === 'Mara').injection).toBe('pinned');
        expect(draftToNpcInput({ name: 'X', storyHook: 'Owes the PC money' }, null, 'fit').hook).toBe('Owes the PC money');
    });
});

describe('casting director runner', () => {
    let npcs;
    let cfg;
    const store = {
        getState: (m) => (m === 'npcs' ? npcs : m === 'world' ? { location: 'Clarity Tower', cast: { v: { name: 'Vaiva', presence: 'present' } } } : {}),
        recordUserEdit: (_m, { delta }) => { npcs = npcsModule.apply(npcs, delta, { source: 'user' }).state; return { id: 'e' }; },
    };

    beforeEach(() => {
        npcs = bank();
        cfg = { enabled: true, modules: { npcs: true }, npcs: { injectionLimit: 3, casting: { enabled: true, everyTurns: 2, onSceneChange: true } }, workers: {} };
        fakeChat.length = 0;
        fakeChat.push({ is_user: true, mes: 'Where is Noah?' }, { name: 'Narrator', mes: 'The tower hums.', extra: { gf_seq: 7 } });
        llmQueue.length = 0;
    });

    it('records the pick, then waits for the turn interval or a scene change', async () => {
        const dir = createCastingDirector({ store, getConfig: () => cfg });
        expect(currentTurnSeq()).toBe(7);
        llmQueue.push('{"cast":[{"name":"Noah Atropos","why":"asked about"}],"note":"Noah may arrive"}');
        const res = await dir.maybeRun();
        expect(res).toMatchObject({ ok: true, reason: 'first run' });
        expect(npcs.casting).toMatchObject({ seq: 7, sceneSig: 'clarity tower|vaiva', note: 'Noah may arrive' });
        expect((await dir.maybeRun()).skipped).toBe('not due');
        fakeChat.push({ mes: 'later', extra: { gf_seq: 9 } });
        llmQueue.push('{"cast":[]}');
        expect((await dir.maybeRun()).reason).toBe('2 turns passed');
        expect(npcs.casting.selected).toEqual([]);
    });

    it('skips when disabled unless forced, and when pinned/on-screen NPCs fill every slot', async () => {
        cfg.npcs.casting.enabled = false;
        const dir = createCastingDirector({ store, getConfig: () => cfg });
        expect((await dir.maybeRun()).skipped).toBe('casting director off');
        llmQueue.push('{"cast":[{"name":"Claire Atropos"}]}');
        expect((await dir.maybeRun({ force: true })).ok).toBe(true);
        cfg.npcs.injectionLimit = 2;
        expect((await dir.maybeRun({ force: true })).skipped).toMatch(/all slots taken/);
    });
});
