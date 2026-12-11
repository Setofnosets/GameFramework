import { describe, it, expect, vi, beforeEach } from 'vitest';

const llmQueue = [];
vi.mock('../src/host/st.js', () => ({
    extension_settings: {},
    getContext: () => ({ characters: [], chat: [{ is_user: true, mes: 'I hold out the purification charm.' }, { name: 'Claire', mes: 'Light floods Claire as the corruption burns away.' }] }),
    saveSettingsDebounced: () => {},
    getRequestHeaders: () => ({}),
    name1: 'Alex',
    sendLlmRequest: vi.fn(async () => llmQueue.shift() ?? ''),
    hydrateCharacterCard: vi.fn(async () => null),
    uploadLibraryPortraitFile: async () => null,
    world_names: [],
    loadWorldInfo: async () => null,
    saveWorldInfo: async () => {},
    createNewWorldInfo: async () => {},
    createWorldInfoEntry: () => ({}),
}));

const settingsRoot = {};
vi.mock('../src/host/storage.js', () => ({ getSettingsRoot: () => settingsRoot }));

import {
    ensureForms,
    swapForm,
    addForm,
    reachableLinks,
    addCurrentEntry,
    removeCurrentEntry,
    promoteCurrentEntry,
    formatFormLines,
    clerkNpcStateView,
    suggestTriggerFromNotes,
} from '../src/core/entities/npc-forms.js';
import { linkInGroups, unlinkInGroups, buildFormsFromGroup, removeMemberFromGroups } from '../src/core/entities/form-groups.js';
import { npcsModule, createNpcRecord, exportPortableNpcs, importPortableNpcs } from '../src/modules/npcs.js';
import { whoIs } from '../src/core/entities/names.js';
import { buildClerkMessages } from '../src/modules/clerk-protocol.js';
import { createLibraryCharacterRecord } from '../src/core/entities/character-library.js';
import { saveCharacterToLibrary, listFormGroups, getFormGroupFor, deleteLibraryCharacter } from '../src/host/character-library.js';
import { draftToNpcInput, commitNpcToChat } from '../src/host/card-importer.js';
import { addFormFromLibrary, swapNpcForm, runPendingFormFits, deleteFormLink } from '../src/host/npc-forms.js';

function claire() {
    const rec = createNpcRecord({ name: 'Claire Atropos', role: 'COO of Clarity Inc.', appearance: 'Black silk dress', alignment: 'Evil', innerCircle: ['Noah'], readOnPc: 'Sees a pet' });
    ensureForms(rec);
    addForm(rec, { id: 'lach', label: 'Claire Lachesis', name: 'Claire Lachesis', role: 'Superhero', appearance: 'White angel wings', alignment: 'Good' },
        { from: rec.activeFormId, trigger: 'Purified by the Lachesis ritual', direction: 'one_way', mode: 'as_is' });
    return rec;
}

describe('npc-forms core', () => {
    it('migrates legacy records into a single base form', () => {
        const rec = ensureForms(createNpcRecord({ name: 'Mara', role: 'Smith' }));
        expect(rec.forms).toHaveLength(1);
        expect(rec.activeFormId).toBe('base');
        expect(rec.forms[0].role).toBe('Smith');
    });

    it('swaps forms, keeps shared fields, drops outfits, snapshots edits', () => {
        const rec = claire();
        rec.role = 'COO (edited)';
        addCurrentEntry(rec, { aspect: 'outfit', text: 'Torn dress' }, 1);
        addCurrentEntry(rec, { aspect: 'injury', text: 'Cut cheek', duration: 'permanent' }, 1);
        const res = swapForm(rec, 'Claire Lachesis', { requireLink: true, reason: 'ritual', seq: 5 });
        expect(res.ok).toBe(true);
        expect(rec.name).toBe('Claire Lachesis');
        expect(rec.appearance).toBe('White angel wings');
        expect(rec.innerCircle).toEqual(['Noah']);
        expect(rec.readOnPc).toBe('Sees a pet');
        expect(rec.current.map(c => c.text)).toEqual(['Cut cheek']);
        expect(rec.forms.find(f => f.id === 'base').role).toBe('COO (edited)');
        expect(rec.formHistory.at(-1)).toMatchObject({ from: 'base', to: 'lach', reason: 'ritual' });
    });

    it('enforces link direction when a link is required', () => {
        const rec = claire();
        swapForm(rec, 'lach', { requireLink: true });
        expect(reachableLinks(rec)).toHaveLength(0);
        expect(swapForm(rec, 'base', { requireLink: true }).ok).toBe(false);
        expect(swapForm(rec, 'base', { requireLink: false }).ok).toBe(true);
        rec.formLinks[0].direction = 'two_way';
        expect(swapForm(rec, 'lach', { requireLink: true }).ok).toBe(true);
        expect(swapForm(rec, 'base', { requireLink: true }).ok).toBe(true);
    });

    it('flags fit links as pending', () => {
        const rec = claire();
        rec.formLinks[0].mode = 'fit';
        swapForm(rec, 'lach', { reason: 'ritual', seq: 3 });
        expect(rec.pendingFit).toMatchObject({ formId: 'lach', fromId: 'base', reason: 'ritual' });
    });

    it('manages current entries: replace outfits, dedupe, fuzzy remove, promote', () => {
        const rec = claire();
        addCurrentEntry(rec, { aspect: 'outfit', text: 'Gala gown' });
        addCurrentEntry(rec, { aspect: 'outfit', text: 'Tactical suit' });
        addCurrentEntry(rec, { aspect: 'ability', text: 'Can fly', duration: 'permanent' });
        addCurrentEntry(rec, { aspect: 'ability', text: 'can fly', duration: 'permanent' });
        expect(rec.current.map(c => c.text)).toEqual(['Tactical suit', 'Can fly']);
        expect(removeCurrentEntry(rec, { text: 'tactical' })).toBe(true);
        const id = rec.current[0].id;
        expect(promoteCurrentEntry(rec, id).field).toBe('notes');
        expect(rec.notes).toMatch(/Ability: Can fly/);
        expect(rec.current).toHaveLength(0);
    });

    it('only reveals triggers to the storyteller for steer links', () => {
        const rec = claire();
        expect(formatFormLines(rec).join('\n')).not.toMatch(/Purified/);
        rec.formLinks[0].steer = true;
        expect(formatFormLines(rec).join('\n')).toMatch(/May become Claire Lachesis if: Purified/);
        swapForm(rec, 'lach');
        expect(formatFormLines(rec).join('\n')).toMatch(/Formerly: Claire Atropos/);
    });

    it('gives the Clerk forms, swaps and current entries', () => {
        const rec = claire();
        addCurrentEntry(rec, { aspect: 'injury', text: 'Limping' });
        const view = clerkNpcStateView(rec);
        expect(view.possibleSwaps).toEqual([{ toForm: 'Claire Lachesis', trigger: 'Purified by the Lachesis ritual' }]);
        expect(view.current[0]).toMatchObject({ aspect: 'injury', text: 'Limping' });
        expect(clerkNpcStateView(createNpcRecord({ name: 'Plain' }))).toBe(null);
    });

    it('suggests triggers from "Transformation into X" notes', () => {
        expect(suggestTriggerFromNotes(['Abilities: x\nTransformation into Claire Lachesis: Cleansed by Vaiva.'], ['Claire Lachesis'])).toBe('Cleansed by Vaiva.');
        expect(suggestTriggerFromNotes(['Transformation into Redraw: Converted.'], ['Someone Else'])).toBe('');
    });

    it('lets whoIs find an NPC by any form name', () => {
        const rec = claire();
        swapForm(rec, 'lach');
        expect(whoIs({ claire: rec }, 'Claire Atropos')).toBe('claire');
        expect(whoIs({ claire: rec }, 'Claire Lachesis')).toBe('claire');
    });
});

describe('npcs module deltas', () => {
    const base = () => ({ records: { claire: claire() }, ignoredNames: [] });

    it('Clerk swaps only along links; user swaps freely; undo restores', () => {
        let s = base();
        let r = npcsModule.apply(s, { swapForm: [{ name: 'Claire Atropos', toForm: 'Claire Lachesis', reason: 'ritual' }] }, { source: 'clerk', seq: 4 });
        expect(r.state.records.claire.name).toBe('Claire Lachesis');
        r = npcsModule.apply(r.state, { swapForm: [{ name: 'Claire Lachesis', toForm: 'Claire Atropos' }] }, { source: 'clerk', seq: 5 });
        expect(r.state.records.claire.name).toBe('Claire Lachesis');
        expect(r.notes.join()).toMatch(/No link allows/);
        const hid = r.state.records.claire.history.at(-1).id;
        r = npcsModule.apply(r.state, { undo: { key: 'claire', historyId: hid } }, { source: 'user', seq: 6 });
        expect(r.state.records.claire.name).toBe('Claire Atropos');
        expect(r.state.records.claire.activeFormId).toBe('base');
    });

    it('Clerk adds/removes current entries and temporary ones expire', () => {
        let r = npcsModule.apply(base(), { current: [{ name: 'Claire Atropos', op: 'add', aspect: 'condition', text: 'Dazed', turns: 2 }] }, { source: 'clerk', seq: 10 });
        expect(r.state.records.claire.current[0]).toMatchObject({ text: 'Dazed', expiresSeq: 12 });
        r = npcsModule.apply(r.state, {}, { source: 'clerk', seq: 11 });
        expect(r.state.records.claire.current).toHaveLength(1);
        r = npcsModule.apply(r.state, {}, { source: 'clerk', seq: 12 });
        expect(r.state.records.claire.current).toHaveLength(0);
    });

    it('Clerk cannot add forms or links; the user can', () => {
        const r = npcsModule.apply(base(), { addForm: [{ key: 'claire', form: { id: 'x', name: 'X' } }] }, { source: 'clerk', seq: 1 });
        expect(r.state.records.claire.forms).toHaveLength(2);
        const u = npcsModule.apply(base(), { addForm: [{ key: 'claire', form: { id: 'x', name: 'X' } }] }, { source: 'user', seq: 1 });
        expect(u.state.records.claire.forms).toHaveLength(3);
    });

    it('projects current state and keeps forms through export/import', () => {
        const s = base();
        addCurrentEntry(s.records.claire, { aspect: 'injury', text: 'Broken wrist', duration: 'permanent' });
        const p = npcsModule.projectForPrompt(s, { presentNames: ['Claire Atropos'] });
        expect(p.fullText).toMatch(/Current state \(overrides the above\):\n- injury \(lasting\): Broken wrist/);
        expect(p.compactText).toMatch(/Now: Broken wrist/);
        const back = Object.values(importPortableNpcs(exportPortableNpcs(s.records), { mode: 'replace' }).records)[0];
        expect(back.forms).toHaveLength(2);
        expect(back.formLinks[0].trigger).toMatch(/Lachesis ritual/);
        expect(back.current[0].text).toBe('Broken wrist');
    });

    it('feeds npcState and new ops to the Clerk prompt', () => {
        const msgs = buildClerkMessages({ config: { modules: { npcs: true } }, state: { npcs: base() } });
        expect(msgs[0].content).toMatch(/"swapForm"/);
        expect(msgs[0].content).toMatch(/NPC Form Swaps/);
        expect(msgs[1].content).toMatch(/"possibleSwaps"/);
    });
});

describe('Library form groups', () => {
    it('links, merges, unlinks and builds chat forms', () => {
        let { groups } = linkInGroups([], { from: 'a', to: 'b', trigger: 't1' });
        ({ groups } = linkInGroups(groups, { from: 'c', to: 'd' }));
        expect(groups).toHaveLength(2);
        const res = linkInGroups(groups, { from: 'b', to: 'c', direction: 'two_way' });
        expect(res.groups).toHaveLength(1);
        expect(res.group.members.sort()).toEqual(['a', 'b', 'c', 'd']);
        const again = linkInGroups(res.groups, { from: 'a', to: 'b', trigger: 't2' });
        expect(again.group.links.filter(l => l.from === 'a')).toHaveLength(1);
        expect(again.group.links.find(l => l.from === 'a').trigger).toBe('t2');
        const pruned = unlinkInGroups(again.groups, again.group.links.find(l => l.from === 'c').id);
        expect(pruned[0].members).not.toContain('d');
        expect(removeMemberFromGroups(pruned, 'b')).toHaveLength(0);

        const libs = ['a', 'b'].map(id => createLibraryCharacterRecord({ id, name: id.toUpperCase(), role: `role ${id}` }));
        const built = buildFormsFromGroup(linkInGroups([], { from: 'a', to: 'b' }).group, libs, 'b');
        expect(built.forms.map(f => f.label)).toEqual(['A', 'B']);
        expect(built.activeFormId).toBe('b');
    });
});

describe('host flows', () => {
    let npcs;
    const runtime = {
        getConfig: () => ({ workers: {} }),
        store: {
            getState: (m) => (m === 'npcs' ? npcs : {}),
            recordUserEdit: (_m, { delta }) => {
                npcs = npcsModule.apply(npcs, delta, { source: 'user', seq: 7 }).state;
                return { id: 'e' };
            },
        },
    };

    beforeEach(() => {
        npcs = npcsModule.empty();
        for (const k of Object.keys(settingsRoot)) delete settingsRoot[k];
    });

    async function seedLibraryPair() {
        const a = await saveCharacterToLibrary({ name: 'Aurelia Longshot', role: 'Hero', sourceCard: { avatar: 'a.png', name: 'Aurelia' } });
        const b = await saveCharacterToLibrary({ name: 'Redraw', role: 'Villain', notes: 'Transformation into Redraw: Converted by Clarity.' });
        return { a, b };
    }

    it('adds a form from the Library and mirrors the link there; deletes both ways', async () => {
        const { a, b } = await seedLibraryPair();
        commitNpcToChat(runtime, draftToNpcInput({ name: 'Aurelia Longshot' }, a));
        const key = Object.keys(npcs.records)[0];
        const out = addFormFromLibrary(runtime, key, b, { link: { trigger: 'Converted', mode: 'fit' } });
        expect(out.libraryLinked).toBe(true);
        expect(npcs.records[key].forms.map(f => f.label)).toEqual(['Aurelia Longshot', 'Redraw']);
        expect(getFormGroupFor(a.id).links[0]).toMatchObject({ from: a.id, to: b.id, trigger: 'Converted', mode: 'fit' });

        deleteFormLink(runtime, key, npcs.records[key].formLinks[0].id);
        expect(npcs.records[key].formLinks).toHaveLength(0);
        expect(listFormGroups()).toHaveLength(0);
    });

    it('imports a whole Library group, starting in the chosen form', async () => {
        const { a, b } = await seedLibraryPair();
        const { saveLibraryFormLink } = await import('../src/host/character-library.js');
        saveLibraryFormLink({ from: a.id, to: b.id, trigger: 'Converted' });
        const input = draftToNpcInput({ name: 'Aurelia Longshot', role: 'Hero (edited)' }, a, 'as_is', { startFormId: b.id });
        commitNpcToChat(runtime, input);
        const rec = Object.values(npcs.records)[0];
        expect(rec.name).toBe('Redraw');
        expect(rec.activeFormId).toBe(b.id);
        expect(rec.forms.find(f => f.id === a.id).role).toBe('Hero (edited)');
        expect(rec.formLinks[0].trigger).toBe('Converted');

        // Re-importing the inactive card updates only that form.
        const re = draftToNpcInput({ name: 'Aurelia Longshot', role: 'Hero v2' }, a, 'as_is', { includeGroup: false });
        const conflict = commitNpcToChat(runtime, re);
        expect(conflict).toMatchObject({ conflict: true, isOtherForm: true, existingName: 'Redraw' });
        commitNpcToChat(runtime, re, { overwrite: true });
        const after = Object.values(npcs.records)[0];
        expect(after.name).toBe('Redraw');
        expect(after.forms.find(f => f.id === a.id).role).toBe('Hero v2');

        deleteLibraryCharacter(b.id);
        expect(listFormGroups()).toHaveLength(0);
    });

    it('runs the fit-to-story pass after a fit swap and clears the flag on failure', async () => {
        const { a, b } = await seedLibraryPair();
        commitNpcToChat(runtime, draftToNpcInput({ name: 'Aurelia Longshot' }, a));
        const key = Object.keys(npcs.records)[0];
        addFormFromLibrary(runtime, key, b, { link: { trigger: 'Converted', mode: 'fit' } });

        llmQueue.push('{"background":"Converted last night; still remembers Alex.","currentRemove":[],"summary":"Remembers Alex"}');
        const res = await swapNpcForm(runtime, key, b.id, { reason: 'Caught in the lab' });
        expect(res.fitted).toHaveLength(1);
        expect(npcs.records[key].background).toMatch(/remembers Alex/);
        expect(npcs.records[key].forms.find(f => f.id === b.id).background).toMatch(/remembers Alex/);
        expect(npcs.records[key].pendingFit).toBeUndefined();

        await swapNpcForm(runtime, key, a.id);
        npcs.records[key].formLinks[0].direction = 'two_way';
        llmQueue.push('not json');
        const bad = await swapNpcForm(runtime, key, b.id);
        expect(bad.failed).toHaveLength(1);
        expect(npcs.records[key].pendingFit).toBeUndefined();
        expect(npcs.records[key].name).toBe('Redraw');
    });

    it('runPendingFormFits is a no-op with nothing pending', async () => {
        expect(await runPendingFormFits(runtime)).toEqual({ fitted: [], failed: [] });
    });
});
