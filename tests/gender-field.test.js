import { describe, it, expect } from 'vitest';
import { npcsModule, createNpcRecord, exportPortableNpcs, importPortableNpcs, npcAiSchema, NPC_DEFAULT_FIELDS } from '../src/modules/npcs.js';
import { rpgSheetModule } from '../src/modules/rpg-sheet.js';
import {
    createLibraryCharacterRecord,
    extractIdentityFromNpc,
    libraryRecordToNpcRecord,
    libraryRecordToSheetUnit,
    extractCharacterFromSheetUnit,
    parseMultihogCoreText,
} from '../src/core/entities/character-library.js';
import { buildHeuristicDraft, buildCardParseMessages, parseCardParseResponse } from '../src/core/entities/card-import.js';
import { buildClerkMessages } from '../src/modules/clerk-protocol.js';

describe('gender field', () => {
    it('is a core NPC field right after species and shows in the vitals', () => {
        const ids = NPC_DEFAULT_FIELDS.map(f => f.id);
        expect(ids.indexOf('gender')).toBe(ids.indexOf('species') + 1);
        const rec = createNpcRecord({ name: 'Mira', age: '30', gender: 'Woman', species: 'Elf' });
        const out = npcsModule.projectForPrompt({ records: { mira: rec } }, { recentText: 'Mira', presentNames: ['Mira'] });
        expect(out.fullText).toMatch(/vitals="30, Woman, Elf"/);
    });

    it('is created by the AI and survives export/import', () => {
        const { state } = npcsModule.apply(npcsModule.empty(), { create: [{ name: 'Tov', gender: 'Non-binary', sex: 'Male' }] }, { seq: 1, source: 'clerk' });
        expect(state.records.tov).toMatchObject({ gender: 'Non-binary', sex: 'Male' });
        const back = Object.values(importPortableNpcs(exportPortableNpcs(state.records), { mode: 'replace' }).records)[0];
        expect(back.gender).toBe('Non-binary');
        expect(npcAiSchema({}).createTemplate).toMatch(/"gender": ""/);
        expect(buildClerkMessages({ config: { modules: { npcs: true } }, state: {} })[0].content).toMatch(/"gender" = gender identity/);
    });

    it('carries through library, sheet and party conversions without overwriting sex', () => {
        const lib = extractIdentityFromNpc(createNpcRecord({ name: 'Mira', gender: 'Woman', sex: 'Female' }));
        expect(lib).toMatchObject({ gender: 'Woman', sex: 'Female' });
        expect(createLibraryCharacterRecord({ name: 'X', gender: 'Man' }).sex).toBe('');
        expect(libraryRecordToNpcRecord(lib).gender).toBe('Woman');
        const unit = libraryRecordToSheetUnit(lib);
        expect(unit.gender).toBe('Woman');
        expect(extractCharacterFromSheetUnit(unit).gender).toBe('Woman');

        let sheet = rpgSheetModule.apply(rpgSheetModule.empty(), { pc: { gender: 'Woman' }, partyAdd: [{ name: 'Ally', gender: 'Man' }] }, { source: 'user' }).state;
        expect(sheet.pc.gender).toBe('Woman');
        expect(sheet.party.ally.gender).toBe('Man');
        expect(rpgSheetModule.projectForPrompt(sheet, { config: {} }).fullText || '').toBeDefined();
    });

    it('is parsed from cards and Multihog files', () => {
        const h = buildHeuristicDraft({ name: 'Rin', description: 'Gender: Woman\nSex: Female\nSpecies: Kitsune' });
        expect(h.fields).toMatchObject({ gender: 'Woman', sex: 'Female' });
        expect(buildCardParseMessages({ card: { name: 'Rin', description: 'x' } })[0].content).toMatch(/"gender": ""/);
        expect(parseCardParseResponse('{"gender":"Woman"}').fields.gender).toBe('Woman');
        expect(parseMultihogCoreText('Gender: Man\nSex: Male').gender).toBe('Man');
    });
});
