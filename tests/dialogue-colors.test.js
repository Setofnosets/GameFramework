import { describe, it, expect } from 'vitest';
import {
    DIALOGUE_PALETTE,
    buildDialogueColorDirective,
    normalizeDialogueColor,
    resolveDialogueColors,
    stripDialogueColors,
} from '../src/core/entities/dialogue-color.js';
import { npcsModule, exportPortableNpcs, importPortableNpcs } from '../src/modules/npcs.js';
import { extractIdentityFromNpc, libraryRecordToNpcRecord } from '../src/core/entities/character-library.js';
import { createDefaultConfig } from '../src/core/config/blueprints.js';
import { composePromptZones } from '../src/core/prompt/composer.js';
import { scanChatSlop } from '../src/modules/writing-craft.js';

const config = createDefaultConfig('lite_rp');
const user = { source: 'user', seq: 1, config };
const bank = (...names) => npcsModule.apply(npcsModule.empty(), { create: names.map(name => ({ name })) }, user).state;
const colorsOf = (state) => Object.values(state.records).map(r => r.dialogueColor);

describe('Dialogue color values', () => {
    it('accepts the usual ways to write a hex code and nothing else', () => {
        expect(normalizeDialogueColor('#4FC3F7')).toBe('#4fc3f7');
        expect(normalizeDialogueColor('abc')).toBe('#aabbcc');
        expect(normalizeDialogueColor('none')).toBe('none');
        for (const bad of ['red', '#12345', '#fff"><script>', null, undefined]) expect(normalizeDialogueColor(bad)).toBe('');
    });

    it('gives everybody a different color, also past the end of the palette', () => {
        const names = Array.from({ length: DIALOGUE_PALETTE.length * 3 }, (_, i) => `Person ${i}`);
        const colors = colorsOf(bank(...names));
        expect(new Set(colors).size).toBe(names.length);
        expect(colors.every(c => /^#[0-9a-f]{6}$/.test(c))).toBe(true);
    });
});

describe('Dialogue colors in the NPC Bank', () => {
    it('keeps colors where they are when people are added, changed or deleted', () => {
        let state = bank('Mira', 'Tobin');
        const before = { ...resolveDialogueColors(state.records) };
        state = npcsModule.apply(state, { create: [{ name: 'Oswin' }] }, { source: 'clerk', seq: 2, config }).state;
        state = npcsModule.apply(state, { deleteKey: 'mira' }, user).state;
        expect(state.records.tobin.dialogueColor).toBe(before.tobin);
        expect(state.records.oswin.dialogueColor).toMatch(/^#/);
    });

    it('colors NPCs saved by an older version, the same before and after they are stored', () => {
        const old = bank('Mira', 'Tobin');
        for (const r of Object.values(old.records)) delete r.dialogueColor;
        const shown = resolveDialogueColors(old.records);
        const state = npcsModule.apply(old, { update: [{ key: 'mira', field: 'dialogueColor', value: shown.tobin }] }, user).state;
        expect(state.records.mira.dialogueColor).toBe(shown.tobin);
        expect(state.records.tobin.dialogueColor).toBe(shown.tobin);
    });

    it('lets the user set, switch off and undo a color, and refuses the Clerk', () => {
        const start = bank('Mira');
        const auto = start.records.mira.dialogueColor;
        const set = (s, value, ctx = user) => npcsModule.apply(s, { update: [{ key: 'mira', field: 'dialogueColor', value }] }, ctx);
        const red = set(start, '#F00').state;
        expect(red.records.mira.dialogueColor).toBe('#ff0000');
        expect(set(red, 'none').state.records.mira.dialogueColor).toBe('none');
        expect(set(red, '').state.records.mira.dialogueColor).toBe(auto);
        const refused = set(red, '#00ff00', { source: 'clerk', seq: 3, config });
        expect(refused.state.records.mira.dialogueColor).toBe('#ff0000');
        expect(refused.notes.join()).toContain('dialogueColor');
        const undone = npcsModule.apply(red, { undo: { key: 'mira', historyId: red.records.mira.history.at(-1).id } }, user).state;
        expect(undone.records.mira.dialogueColor).toBe(auto);
    });

    it('stores nothing while the setting is off', () => {
        const off = { ...config, npcs: { ...config.npcs, dialogueColors: false } };
        const state = npcsModule.apply(npcsModule.empty(), { create: [{ name: 'Mira' }] }, { ...user, config: off }).state;
        expect(state.records.mira.dialogueColor).toBe('');
    });

    it('travels through the Library and backups, but a newcomer never takes a color in use', () => {
        const state = npcsModule.apply(bank('Mira'), { update: [{ key: 'mira', field: 'dialogueColor', value: '#123456' }] }, user).state;
        const fromLibrary = libraryRecordToNpcRecord(extractIdentityFromNpc(state.records.mira));
        expect(fromLibrary.dialogueColor).toBe('#123456');
        expect(npcsModule.apply(bank('Tobin'), { create: [fromLibrary] }, user).state.records.mira.dialogueColor).toBe('#123456');
        const twin = npcsModule.apply(state, { create: [{ ...fromLibrary, name: 'Oswin' }] }, user).state;
        expect(twin.records.oswin.dialogueColor).not.toBe('#123456');

        expect(importPortableNpcs(exportPortableNpcs(state.records)).records.mira.dialogueColor).toBe('#123456');
        // A backup from before colors existed leaves the current color alone.
        const merged = importPortableNpcs({ npcs: [{ name: 'Mira', role: 'Smith' }] }, { existing: state.records });
        expect(merged.records.mira).toMatchObject({ role: 'Smith', dialogueColor: '#123456' });
    });
});

describe('Dialogue colors in the prompt', () => {
    const compose = (npcs, cfg = config, extra = {}) => composePromptZones({
        config: cfg, modules: { npcs: npcsModule }, state: { npcs }, recentText: 'Mira waves.', ...extra,
    }).dynamicText;

    it('tells the narrator which color each known NPC speaks in', () => {
        let state = bank('Mira', 'Tobin', 'Oswin');
        state = npcsModule.apply(state, { update: [{ key: 'oswin', field: 'dialogueColor', value: 'none' }] }, user).state;
        const text = compose(state);
        expect(text).toContain(`- Mira: ${state.records.mira.dialogueColor}`);
        expect(text).toContain(`- Tobin: ${state.records.tobin.dialogueColor}`);
        expect(text).not.toContain('- Oswin: ');
        expect(text).toMatch(/<font color="#[0-9a-f]{6}">"/);
    });

    it('survives a budget that squeezes everything else', () => {
        expect(compose(bank('Mira'), { ...config, tokenBudget: 1 })).toContain('<Dialogue_Colors>');
    });

    it('is left out when switched off, with no NPCs, or when the reply is not the narrator\'s', () => {
        const off = { ...config, npcs: { ...config.npcs, dialogueColors: false } };
        expect(compose(bank('Mira'), off)).not.toContain('Dialogue_Colors');
        expect(compose(npcsModule.empty())).not.toContain('Dialogue_Colors');
        expect(compose(bank('Mira'), config, { planAllowed: false })).not.toContain('Dialogue_Colors');
        expect(buildDialogueColorDirective([{ name: 'Mira', color: 'none' }])).toBe('');
    });
});

describe('Colored replies read by the other workers', () => {
    it('drops only the color tags', () => {
        expect(stripDialogueColors('Mira nods. <font color="#4fc3f7">"Hi, <em>you</em>."</font>')).toBe('Mira nods. "Hi, <em>you</em>."');
    });

    it('does not report the tag itself as an overused phrase', () => {
        const mes = '<font color="#ffaabb">"Yes."</font> <font color="#ffaabb">"No."</font>';
        expect(scanChatSlop([{ mes }, { mes }])).toEqual([]);
    });
});
