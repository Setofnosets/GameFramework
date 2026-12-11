import { describe, it, expect, vi } from 'vitest';

vi.mock('../src/host/st.js', () => ({
    extension_settings: {},
    getContext: () => ({}),
    saveSettingsDebounced: () => {},
    saveMetadataDebounced: () => {},
    saveChat: () => {},
    getRequestHeaders: () => ({}),
    name1: 'User',
    sendLlmRequest: null,
    activateSillyTavernPersona: async () => ({ ok: true }),
    uploadLibraryPortraitFile: async () => null,
}));

import {
    createLibraryCharacterRecord,
    extractIdentityFromNpc,
    extractCharacterFromSheetUnit,
    libraryRecordToSheetUnit,
    stCardToDraftInput,
    stPersonaToDraftInput,
    parseMultihogCoreText,
    serializeLibraryCharacter,
    serializeLibraryPack,
    parseImportedCharacterPackages,
} from '../src/core/entities/character-library.js';
import { buildCharacterDraftFromSource, commitCharacterDraftToRuntime } from '../src/host/character-creator.js';
import { createStateStore } from '../src/core/store/store.js';
import { rpgSheetModule } from '../src/modules/rpg-sheet.js';
import { classSystemModule } from '../src/modules/class-system-module.js';
import { skillsModule } from '../src/modules/skills-module.js';
import { economyModule } from '../src/modules/economy-module.js';
import { worldModule } from '../src/modules/world.js';
import { getRuleset } from '../src/core/rulesets/rulesets.js';

describe('Feature 1: Global Character Library & Unified Character Creator', () => {
    it('strips campaign-only fields when extracting from NPC and preserves buildSnapshot from Sheet Unit', () => {
        const libNpc = extractIdentityFromNpc({
            name: 'Vex',
            role: 'Smuggler',
            appearance: 'Scarred cheek, dark cloak',
            readOnPc: 'Distrusts the PC deeply',
            agenda: 'Steal the crown tonight',
            innerCircle: ['Captain Vance'],
        });
        expect(libNpc.name).toBe('Vex');
        expect(libNpc.readOnPc).toBeUndefined();
        expect(libNpc.agenda).toBeUndefined();
        expect(libNpc.buildSnapshot).toBeNull();

        const libPc = extractCharacterFromSheetUnit({
            name: 'Aria',
            species: 'High Elf',
            className: 'Spellblade',
            level: 4,
            maxHp: 48,
            attributes: { STR: 14, INT: 16 },
            bio: 'A wandering arcane duelist.',
        }, { includeBuildSnapshot: true, rulesetId: 'dnd_lite' });
        expect(libPc.species).toBe('High Elf');
        expect(libPc.buildSnapshot).toBeTruthy();
        expect(libPc.buildSnapshot.level).toBe(4);
        expect(libPc.buildSnapshot.className).toBe('Spellblade');
    });

    it('round-trips .gfchar.json single & pack exports with embedded portrait and auto-imports Combat-Multihog .mnpc.json', () => {
        const rec = createLibraryCharacterRecord({
            name: 'Seraphina',
            species: 'Tiefling',
            role: 'Warlock',
            appearance: 'Amber eyes and curved horns',
            background: 'Escaped an infernal pact.',
        });
        const fakePng = 'data:image/png;base64,iVBORw0KGgo=';
        const singlePkg = serializeLibraryCharacter(rec, fakePng);
        const parsedSingle = parseImportedCharacterPackages(JSON.stringify(singlePkg));
        expect(parsedSingle.ok).toBe(true);
        expect(parsedSingle.items[0].record.name).toBe('Seraphina');
        expect(parsedSingle.items[0].portraitSrc).toBe(fakePng);

        const packPkg = serializeLibraryPack([{ record: rec, portraitDataUrl: fakePng }]);
        const parsedPack = parseImportedCharacterPackages(JSON.stringify(packPkg));
        expect(parsedPack.ok).toBe(true);
        expect(parsedPack.items).toHaveLength(1);

        // Combat-Multihog .mnpc.json import
        const mnpc = {
            format: 'multihog-npc',
            version: 1,
            name: 'Lyra',
            keys: ['Lyra', 'Cleric'],
            content: `[CORE]\nSpecies: High Elf\nAge: 112\nAppearance: Silver hair, serene gaze\nPersonality: Compassionate and resolute\nFriendship/Rapport: 85/100\nAffection/Interest: 60/100\n[/CORE]\n[CHRONICLE]\nMet at the tavern\n[/CHRONICLE]`,
            portrait: { mime: 'image/png', data: 'iVBORw0KGgo=' },
        };
        const parsedMnpc = parseImportedCharacterPackages(JSON.stringify(mnpc));
        expect(parsedMnpc.ok).toBe(true);
        expect(parsedMnpc.items[0].record.name).toBe('Lyra');
        expect(parsedMnpc.items[0].record.species).toBe('High Elf');
        expect(parsedMnpc.items[0].record.appearance).toContain('Silver hair');
        expect(parsedMnpc.items[0].record.background).not.toContain('Friendship/Rapport');
        expect(parsedMnpc.items[0].portraitSrc).toBe('data:image/png;base64,iVBORw0KGgo=');
    });

    it('converts ST Character Cards (replacing {{char}}) and ST Personas into drafts', () => {
        const cardDraft = stCardToDraftInput({
            name: 'Kael',
            avatar: 'kael.png',
            data: { description: '{{char}} is a veteran ranger.', personality: '{{char}} speaks softly.' },
        });
        expect(cardDraft.background).toBe('Kael is a veteran ranger.');
        expect(cardDraft.personality).toBe('Kael speaks softly.');
        expect(cardDraft.portrait).toBe('/characters/kael.png');

        const persDraft = stPersonaToDraftInput({ name: 'Ren', description: 'A quiet scholar.' });
        expect(persDraft.name).toBe('Ren');
        expect(persDraft.fromStPersona).toBe(true);
    });

    it('commits PC and Party drafts to rpgSheet (not rpg), seeds classSystem + race + economy, and projects PC identity without imageTags', async () => {
        let meta = {};
        const cfg = {
            modules: { rpgSheet: true, classSystem: true, economy: true, world: true },
            rpg: { rulesetId: 'dnd_lite' },
            classSystem: { trackCompanions: true, racesEnabled: true },
        };
        const store = createStateStore({
            adapter: {
                getChat: () => [],
                getMeta: () => meta,
                saveMeta: () => {},
                applyContext: () => ({ config: cfg }),
            },
            modules: {
                rpgSheet: rpgSheetModule,
                classSystem: classSystemModule,
                skills: skillsModule,
                economy: economyModule,
                world: worldModule,
            },
        });
        const runtime = {
            store,
            getConfig: () => cfg,
            getActiveSchema: () => getRuleset('dnd_lite'),
            syncClassToRpgSheet: () => {},
            refreshAllUi: () => {},
        };

        const pcDraft = await buildCharacterDraftFromSource({
            sourceType: 'library',
            sourceData: createLibraryCharacterRecord({
                name: 'Elara',
                species: 'Star Elf',
                appearance: 'Luminous silver eyes',
                personality: 'Curious and sharp',
                background: 'Seeker of lost constellations.',
                imageTags: '1girl, silver_hair, glowing_eyes',
                portrait: '/characters/elara.png',
                buildSnapshot: { className: 'Astral Mage', level: 3, gear: ['Starlight Staff', 'Traveler Cloak'] },
            }),
            mode: 'as_is',
            schema: getRuleset('dnd_lite'),
        });

        const res = await commitCharacterDraftToRuntime(runtime, pcDraft, {
            target: 'pc',
            seedClassSystem: true,
            seedEconomyGear: true,
        });
        expect(res.ok).toBe(true);

        const rpg = store.getState('rpgSheet');
        expect(rpg.pc.name).toBe('Elara');
        expect(rpg.pc.species).toBe('Star Elf');
        expect(rpg.pc.className).toBe('Astral Mage');

        const proj = rpgSheetModule.projectForPrompt(rpg, { config: cfg, schema: getRuleset('dnd_lite') });
        expect(proj.fullText).toContain('Elara (Lv.3 Star Elf Astral Mage)');
        expect(proj.fullText).toContain('Luminous silver eyes');
        expect(proj.fullText).not.toContain('silver_hair');
        expect(proj.fullText).not.toContain('/characters/elara.png');

        const cs = store.getState('classSystem');
        expect(cs.state.activeClassName).toBe('Astral Mage');
        expect(cs.state.raceName).toBe('Star Elf');

        const eco = store.getState('economy');
        expect((eco.items || []).some(i => i.name === 'Starlight Staff')).toBe(true);

        // Party deploy syncs companion into classSystem.state.companions
        const partyRes = await commitCharacterDraftToRuntime(runtime, {
            name: 'Garrick',
            species: 'Dwarf',
            className: 'Paladin',
            level: 3,
        }, { target: 'party', seedClassSystem: true });
        expect(partyRes.ok).toBe(true);
        expect(store.getState('rpgSheet').party.garrick.name).toBe('Garrick');
        expect(store.getState('classSystem').state.companions.garrick.role).toBe('party');
    });
});
