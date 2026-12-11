import { describe, it, expect } from 'vitest';
import {
    resolveCardLayout,
    resolveSectionLayout,
    normalizeSectionsConfig,
    makeSectionId,
    normalizeSectionValues,
    sectionPromptLines,
    BUILTIN_SECTIONS,
} from '../src/core/entities/card-sections.js';
import {
    npcsModule,
    createNpcRecord,
    mergeNpcRecords,
    exportPortableNpcs,
    importPortableNpcs,
    NPC_DEFAULT_FIELDS,
    npcAiSchema,
} from '../src/modules/npcs.js';
import { rpgSheetModule } from '../src/modules/rpg-sheet.js';
import { buildClerkMessages } from '../src/modules/clerk-protocol.js';
import {
    extractIdentityFromNpc,
    libraryRecordToNpcRecord,
    libraryRecordToSheetUnit,
    extractCharacterFromSheetUnit,
    parseMultihogCoreText,
    createLibraryCharacterRecord,
} from '../src/core/entities/character-library.js';

const cfgWith = (cardSections) => ({ npcs: { cardSections } });
const layoutIds = (cfg, opts = {}) => resolveCardLayout(cfg, { baseFields: NPC_DEFAULT_FIELDS, ...opts }).map(e => e.id);

describe('card section layout', () => {
    it('adds the built-in sections after the fixed NPC fields by default', () => {
        const ids = layoutIds({});
        expect(ids[0]).toBe('name');
        for (const s of BUILTIN_SECTIONS) expect(ids).toContain(s.id);
        expect(ids.indexOf('likes')).toBeGreaterThan(ids.indexOf('hook'));
    });

    it('applies order, hiding, labels and custom sections; core fields cannot be hidden', () => {
        const cfg = cfgWith({
            custom: [{ id: 'cs_rivals', label: 'Rivals', type: 'list', inject: 'scene' }],
            overrides: { orientation: { hidden: true }, personality: { hidden: true }, likes: { label: 'Loves' } },
            order: ['cs_rivals', 'likes', 'name'],
        });
        const layout = resolveCardLayout(cfg, { baseFields: NPC_DEFAULT_FIELDS });
        const ids = layout.map(e => e.id);
        expect(ids.slice(0, 3)).toEqual(['name', 'cs_rivals', 'likes']);
        expect(ids).not.toContain('orientation');
        expect(ids).toContain('personality');
        expect(layout.find(e => e.id === 'likes').label).toBe('Loves');
        expect(layout.find(e => e.id === 'cs_rivals').inject).toBe('scene');
        expect(layoutIds(cfg, { includeHidden: true })).toContain('orientation');
    });

    it('appends one-off sections from the record itself', () => {
        const layout = resolveSectionLayout({}, { customSections: [{ id: 'cs_debts', label: 'Debts', type: 'text' }] });
        expect(layout.at(-1)).toMatchObject({ id: 'cs_debts', scope: 'card', type: 'text' });
    });

    it('refuses ids that would shadow real fields and makes unique custom ids', () => {
        const cs = normalizeSectionsConfig({ custom: [{ id: 'agenda', label: 'Agenda' }, { id: '__proto__' }, { label: 'Hobbies' }] });
        expect(cs.custom.map(d => d.id)).toEqual(['cs_hobbies']);
        expect(makeSectionId('Hobbies', ['cs_hobbies'])).toBe('cs_hobbies_2');
        expect(normalizeSectionValues({ personality: 'x', likes: ['tea', ''], flaws: '' })).toEqual({ likes: ['tea'] });
    });
});

describe('NPC records with sections', () => {
    const apply = (state, delta, source = 'clerk', config = {}) => npcsModule.apply(state, delta, { seq: 1, source, config });

    it('lifts AI section keys into rec.sections on create', () => {
        const { state } = apply(npcsModule.empty(), { create: [{ name: 'Mira', role: 'smith', likes: ['iron', 'rain'], flaws: 'stubborn; proud' }] });
        const rec = state.records.mira;
        expect(rec.sections).toEqual({ likes: ['iron', 'rain'], flaws: ['stubborn', 'proud'] });
        expect(rec.likes).toBeUndefined();
    });

    it('lets the AI update sections unless turned off, and the user always', () => {
        let { state } = apply(npcsModule.empty(), { create: [{ name: 'Mira' }] });
        state = apply(state, { update: [{ name: 'Mira', field: 'likes', op: '+', value: 'tea' }] }).state;
        expect(state.records.mira.sections.likes).toEqual(['tea']);

        const off = cfgWith({ overrides: { likes: { aiUpdate: false } } });
        const res = apply(state, { update: [{ name: 'Mira', field: 'likes', op: '+', value: 'cake' }] }, 'clerk', off);
        expect(res.state.records.mira.sections.likes).toEqual(['tea']);
        expect(res.notes.join(' ')).toMatch(/Refused/);

        const user = apply(state, { update: [{ key: 'mira', field: 'sections.likes', op: '~', value: ['cake', 'pie'] }] }, 'user', off);
        expect(user.state.records.mira.sections.likes).toEqual(['cake', 'pie']);
    });

    it('accepts a section label as the field name and undoes section edits', () => {
        let { state } = apply(npcsModule.empty(), { create: [{ name: 'Mira', goals: ['open a forge'] }] });
        state = apply(state, { update: [{ name: 'Mira', field: 'Goals', op: '+', value: 'find her brother' }] }).state;
        expect(state.records.mira.sections.goals).toEqual(['open a forge', 'find her brother']);
        const h = state.records.mira.history.at(-1);
        expect(h.field).toBe('sections.goals');
        state = apply(state, { undo: { key: 'mira', historyId: h.id } }, 'user').state;
        expect(state.records.mira.sections.goals).toEqual(['open a forge']);
    });

    it('honors AI toggles on fixed fields but never unlocks canonLock', () => {
        let { state } = apply(npcsModule.empty(), { create: [{ name: 'Mira', personality: 'calm' }] });
        const cfg = cfgWith({ overrides: { personality: { aiUpdate: true }, agenda: { aiUpdate: false }, canonLock: { aiUpdate: true } } });
        state = apply(state, { update: [
            { name: 'Mira', field: 'personality', op: '~', value: 'furious' },
            { name: 'Mira', field: 'agenda', op: '~', value: 'revenge' },
            { name: 'Mira', field: 'canonLock', op: '+', value: 'x' },
        ] }, 'clerk', cfg).state;
        expect(state.records.mira.personality).toBe('furious');
        expect(state.records.mira.agenda).toBe('');
        expect(state.records.mira.canonLock).toEqual([]);
    });

    it('adds and removes one-off sections per card (user only)', () => {
        let { state } = apply(npcsModule.empty(), { create: [{ name: 'Mira' }] });
        const def = { id: 'cs_debts', label: 'Debts', type: 'list' };
        expect(apply(state, { addCustomSection: { key: 'mira', def } }).state.records.mira.customSections).toEqual([]);
        state = apply(state, { addCustomSection: { key: 'mira', def } }, 'user').state;
        state = apply(state, { update: [{ name: 'Mira', field: 'cs_debts', op: '+', value: '50 gold to Tam' }] }).state;
        expect(state.records.mira.sections.cs_debts).toEqual(['50 gold to Tam']);
        state = apply(state, { removeCustomSection: { key: 'mira', id: 'cs_debts' } }, 'user').state;
        expect(state.records.mira.customSections).toEqual([]);
        expect(state.records.mira.sections.cs_debts).toBeUndefined();
    });

    it('puts sections in the prompt by inject mode and drops hidden fields', () => {
        const rec = createNpcRecord({
            name: 'Mira', role: 'smith', orientation: 'bi',
            sections: { likes: ['iron'], fears: ['fire'], cs_notes: ['owes Tam'] },
        });
        const config = cfgWith({
            custom: [{ id: 'cs_notes', label: 'GM Notes', inject: 'never' }],
            overrides: { fears: { inject: 'scene' }, orientation: { hidden: true } },
        });
        const state = { records: { mira: rec } };
        const away = npcsModule.projectForPrompt(state, { recentText: 'Mira', presentNames: [], config }).fullText;
        expect(away).toMatch(/Likes: iron/);
        expect(away).not.toMatch(/Fears/);
        expect(away).not.toMatch(/GM Notes|owes Tam/);
        expect(away).not.toMatch(/vitals=/);
        const here = npcsModule.projectForPrompt(state, { recentText: '', presentNames: ['Mira'], config }).fullText;
        expect(here).toMatch(/Fears: fire/);
    });

    it('merges sections when two NPCs are the same person', () => {
        const records = {
            a: createNpcRecord({ name: 'Newcomer', sections: { likes: ['tea'], flaws: ['shy'] }, customSections: [{ id: 'cs_x', label: 'X' }] }),
            b: createNpcRecord({ name: 'Mira', sections: { likes: ['iron', 'Tea'] } }),
        };
        mergeNpcRecords(records, 'Newcomer', 'Mira');
        expect(records.b.sections).toEqual({ likes: ['iron', 'Tea'], flaws: ['shy'] });
        expect(records.b.customSections.map(d => d.id)).toEqual(['cs_x']);
    });

    it('keeps sections through NPC export/import', () => {
        const rec = createNpcRecord({ name: 'Mira', sections: { goals: ['forge'] }, customSections: [{ id: 'cs_debts', label: 'Debts' }] });
        const back = importPortableNpcs(exportPortableNpcs({ mira: rec }), { mode: 'replace' });
        const r = Object.values(back.records)[0];
        expect(r.sections).toEqual({ goals: ['forge'] });
        expect(r.customSections[0].id).toBe('cs_debts');
    });
});

describe('sections across library, sheet and AI prompts', () => {
    it('carries sections NPC → library → NPC / sheet unit → library', () => {
        const npc = createNpcRecord({ name: 'Mira', sections: { likes: ['iron'] }, customSections: [{ id: 'cs_debts', label: 'Debts' }] });
        const lib = extractIdentityFromNpc(npc);
        expect(lib.sections).toEqual({ likes: ['iron'] });
        expect(libraryRecordToNpcRecord(lib).customSections[0].id).toBe('cs_debts');
        const unit = libraryRecordToSheetUnit(lib);
        expect(unit.sections).toEqual({ likes: ['iron'] });
        expect(extractCharacterFromSheetUnit(unit).sections).toEqual({ likes: ['iron'] });
        expect(createLibraryCharacterRecord({ name: 'X', sections: { bogus__: '' } }).sections).toEqual({});
    });

    it('maps Multihog headers like Likes / Weaknesses onto sections', () => {
        const f = parseMultihogCoreText('[CORE]\nPersonality: kind\nLikes: tea, cats\nWeaknesses:\n- pride\n[/CORE]');
        expect(f.personality).toBe('kind');
        expect(f.sections).toEqual({ likes: ['tea', 'cats'], flaws: ['pride'] });
    });

    it('stores player sections and shows them in the sheet prompt', () => {
        let state = rpgSheetModule.empty();
        state = rpgSheetModule.apply(state, { pc: { sections: { goals: ['avenge father'], likes: [] } } }, { source: 'user' }).state;
        expect(state.pc.sections).toEqual({ goals: ['avenge father'] });
        const out = rpgSheetModule.projectForPrompt(state, { config: {} });
        const text = typeof out === 'string' ? out : (out?.fullText || '');
        expect(text).toMatch(/Goals: avenge father/);
        expect(sectionPromptLines(state.pc, resolveSectionLayout({}), {})).toEqual(['Goals: avenge father']);
    });

    it('tells the AI which sections exist and which it may update', () => {
        const cfg = { modules: { npcs: true }, npcs: { cardSections: {
            custom: [{ id: 'cs_rivals', label: 'Rivals' }],
            overrides: { fears: { hidden: true }, likes: { aiUpdate: false } },
        } } };
        const ai = npcAiSchema(cfg);
        expect(ai.createTemplate).toMatch(/"cs_rivals": \[\]/);
        expect(ai.createTemplate).not.toMatch(/"fears"/);
        expect(ai.updateFields.split('|')).toContain('cs_rivals');
        expect(ai.updateFields.split('|')).not.toContain('likes');
        expect(ai.sectionGuide).toMatch(/cs_rivals = Rivals/);
        const sys = buildClerkMessages({ config: cfg, state: {} })[0].content;
        expect(sys).toMatch(/"cs_rivals": \[\]/);
    });
});
