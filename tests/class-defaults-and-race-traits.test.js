import { describe, it, expect, vi } from 'vitest';

vi.mock('../src/host/st.js', () => ({
    extension_settings: {},
    saveSettingsDebounced: () => {},
    saveMetadataDebounced: () => {},
    saveChat: () => {},
    getRequestHeaders: () => ({}),
    name1: 'User',
    sendLlmRequest: null,
    activateSillyTavernPersona: async () => ({ ok: true }),
    uploadLibraryPortraitFile: async () => null,
    world_names: ['A Unrelated', 'B Unrelated', 'Eldoria Classes', 'Global Lore'],
    loadWorldInfo: async (name) => ({
        entries: { 0: { uid: 0, key: ['order'], comment: `${name} entry`, content: `Lore from ${name}. The Order of the Ninth Bell trains Chronomancers.` } },
    }),
    getContext: () => ({
        characterId: 0,
        characters: [{
            name: 'Mira',
            avatar: 'Mira.png',
            data: {
                extensions: { world: 'Eldoria Classes' },
                character_book: { name: 'Mira book', entries: [{ id: 1, keys: ['bell'], content: 'Embedded: the Bell Choir.', enabled: true }, { id: 2, keys: ['x'], content: 'Off', enabled: false }] },
            },
        }],
        chatMetadata: {},
    }),
    worldInfoModule: { selected_world_info: ['Global Lore'], world_info: { charLore: [] }, METADATA_KEY: 'world_info' },
}));

import {
    createEmptyClassState,
    createEmptyCompanionClassState,
    transitionClass,
    applyMasteryTick,
    applyCombatMasteryTick,
    applyClassEvent,
    syncPartyCompanionsIntoState,
    isUnusedStarterClass,
    computeActiveClassLoadout,
} from '../src/core/class-system/engine.js';
import { classSystemModule } from '../src/modules/class-system-module.js';
import { createDefaultPc, applyLoadoutToUnit, rpgSheetModule } from '../src/modules/rpg-sheet.js';
import { inferClassFromContext, findExplicitClass, CLASS_KITS } from '../src/core/entities/class-inference.js';
import { resolveActiveLorebookNames, loadSelectedLorebookEntries } from '../src/host/class-compiler.js';
import { buildDeterministicCharacter, buildCharacterDraftFromSource, buildQuickStartCampaign } from '../src/host/character-creator.js';

describe('Class Codex: nobody gets a class they do not have', () => {
    it('starts the PC and companions classless with nothing unlocked', () => {
        const empty = classSystemModule.empty();
        expect(empty.state.activeClassId).toBe('');
        expect(empty.state.history).toEqual({});
        expect(empty.codex).toEqual({});

        const comp = createEmptyCompanionClassState('Lyra');
        expect(comp.activeClassId).toBe('');
        expect(comp.history).toEqual({});

        expect(createDefaultPc().className).toBe('');
    });

    it('setting the first class leaves no Warrior behind', () => {
        const res = transitionClass(createEmptyClassState(''), { targetName: 'Paladin', kind: 'base' });
        expect(res.state.activeClassName).toBe('Paladin');
        expect(Object.keys(res.state.history)).toEqual(['paladin']);
        expect(res.toasts[0].text).toBe('Class set: Paladin');
    });

    it('replacing an unused starting class drops it, but a used class stays in history', () => {
        const unused = createEmptyClassState('Warrior');
        expect(isUnusedStarterClass(unused)).toBe(true);
        const replaced = transitionClass(unused, { targetName: 'Rogue', kind: 'base' }).state;
        expect(Object.keys(replaced.history)).toEqual(['rogue']);

        const used = applyMasteryTick(createEmptyClassState('Warrior'), 10).state;
        expect(isUnusedStarterClass(used)).toBe(false);
        const moved = transitionClass(used, { targetName: 'Rogue', kind: 'base' }).state;
        expect(Object.keys(moved.history).sort()).toEqual(['rogue', 'warrior']);
        expect(moved.history.warrior.mastery).toBe(10);
    });

    it('prunes the old placeholder Warrior from existing chats', () => {
        const legacy = classSystemModule.empty();
        legacy.state = transitionClass(createEmptyClassState('Warrior'), { targetName: 'Spellblade', kind: 'discoverable' }).state;
        expect(legacy.state.history.warrior).toBeTruthy();
        const next = classSystemModule.apply(legacy, { events: [] }, {}).state;
        expect(next.state.history.warrior).toBeUndefined();
        expect(next.state.activeClassName).toBe('Spellblade');
    });

    it('a classless character gains no mastery and no combat ticks', () => {
        const st = createEmptyClassState('');
        expect(applyMasteryTick(st, 20).state.mastery).toBe(0);
        expect(applyCombatMasteryTick(st, { outcome: 'victory' }).awarded).toBe(0);
    });

    it('companions get their class from their sheet or from the event that names it', () => {
        let st = createEmptyClassState('');
        st = syncPartyCompanionsIntoState(st, [{ name: 'Garrick' }]);
        expect(st.companions.garrick.activeClassId).toBe('');
        st = syncPartyCompanionsIntoState(st, [{ name: 'Garrick', className: 'Paladin' }]);
        expect(st.companions.garrick.activeClassName).toBe('Paladin');
        expect(Object.keys(st.companions.garrick.history)).toEqual(['paladin']);

        const ev = { type: 'mastery_progress', targetCharacter: 'Lyra', className: 'Cleric', amount: 12 };
        const res = applyClassEvent(st, ev, { trackCompanions: true, pcName: 'Kaelen' });
        expect(res.state.companions.lyra.activeClassName).toBe('Cleric');
        expect(res.state.activeClassId).toBe('');
    });

    it('a companion transition targets only that companion', () => {
        let cs = classSystemModule.empty();
        cs.state = syncPartyCompanionsIntoState(cs.state, [{ name: 'Lyra', className: 'Cleric' }]);
        cs = classSystemModule.apply(cs, { targetCompanionId: 'lyra', transition: { targetName: 'Oracle', kind: 'discoverable' } }, {}).state;
        expect(cs.state.companions.lyra.activeClassName).toBe('Oracle');
        expect(cs.state.activeClassId).toBe('');
        expect(cs.codex.oracle).toBeTruthy();
    });
});

describe('Race traits reach the character sheet', () => {
    const races = {
        star_elf: {
            id: 'star_elf',
            name: 'Star Elf',
            innateSkills: [
                { id: 'star_elf_starsight', name: 'Starsight', category: 'Passive', description: 'Sees by starlight.', effect: 'Darkvision 60ft.' },
                { id: 'star_elf_fey', name: 'Fey Ancestry', category: 'Passive', description: 'Fey blood.', effect: 'Advantage vs charm.' },
            ],
        },
        dwarf: {
            id: 'dwarf',
            name: 'Dwarf',
            innateSkills: [{ id: 'dwarf_stone', name: 'Stonecunning', category: 'Passive', description: 'Knows stone.', effect: '+2 on stonework.' }],
        },
    };

    it('adds race traits, keeps hand-written ones, and swaps them when the race changes', () => {
        const pc = { name: 'Elara', traits: [{ name: 'Determined', category: 'Trait' }, 'Lucky'], abilities: [] };
        const st = { ...createEmptyClassState(''), raceId: 'star_elf', raceName: 'Star Elf' };
        const loadout = computeActiveClassLoadout(st, {}, { racesEnabled: true, races });
        applyLoadoutToUnit(pc, loadout);
        const names = pc.traits.map(t => (typeof t === 'string' ? t : t.name));
        expect(names).toEqual(['Determined', 'Lucky', 'Starsight', 'Fey Ancestry']);
        expect(pc.traits[2].sourceRaceId).toBe('star_elf');

        // Re-syncing doesn't duplicate.
        applyLoadoutToUnit(pc, loadout);
        expect(pc.traits.length).toBe(4);

        const dwarf = computeActiveClassLoadout({ ...st, raceId: 'dwarf', raceName: 'Dwarf' }, {}, { racesEnabled: true, races });
        applyLoadoutToUnit(pc, dwarf);
        expect(pc.traits.map(t => (typeof t === 'string' ? t : t.name))).toEqual(['Determined', 'Lucky', 'Stonecunning']);
    });

    it('syncs party members through the rpgSheet module', () => {
        let rpg = rpgSheetModule.empty();
        rpg = rpgSheetModule.apply(rpg, { partyAdd: [{ name: 'Garrick', species: 'Dwarf', className: 'Paladin' }] }, {}).state;
        const loadout = computeActiveClassLoadout({ ...createEmptyClassState('Paladin'), raceId: 'dwarf' }, {}, { racesEnabled: true, races });
        rpg = rpgSheetModule.apply(rpg, { syncPartyLoadouts: [{ key: 'garrick', loadout, activeClassName: 'Paladin' }] }, {}).state;
        expect(rpg.party.garrick.traits.some(t => t.name === 'Stonecunning')).toBe(true);
    });

    it('the PC loadout sync no longer overwrites the sheet class with an empty one', () => {
        let rpg = rpgSheetModule.empty();
        rpg = rpgSheetModule.apply(rpg, { pc: { className: 'Astral Mage' } }, {}).state;
        const loadout = computeActiveClassLoadout(createEmptyClassState(''), {}, {});
        rpg = rpgSheetModule.apply(rpg, { syncClassLoadout: { loadout, activeClassName: '' } }, {}).state;
        expect(rpg.pc.className).toBe('Astral Mage');
    });
});

describe('Character generator picks a class that fits', () => {
    it('reads an explicit class line', () => {
        expect(findExplicitClass('Name: Mira\nClass: Storm Caller\nAge: 22')).toBe('Storm Caller');
        expect(inferClassFromContext({ text: 'Occupation: blacksmith. Gruff.' }).className).toBe('Blacksmith');
    });

    it('prefers the campaign\'s own custom classes', () => {
        const res = inferClassFromContext({ text: 'She trained for years as a Chronomancer of the Ninth Bell.', knownClasses: ['Chronomancer', 'Warrior'] });
        expect(res).toMatchObject({ className: 'Chronomancer', reason: 'known' });
    });

    it('uses class words and descriptive keywords', () => {
        expect(inferClassFromContext({ text: 'A devout paladin sworn to the sun god.' }).className).toBe('Paladin');
        const thief = inferClassFromContext({ text: 'Grew up picking pockets in the slums; moves through shadows unseen.' });
        expect(thief.className).toBe('Shadowblade');
        expect(thief.traits).toContain('Light Fingers');
        expect(inferClassFromContext({ text: 'A hacker who lives online.', genre: 'modern' }).className).toBe('Netrunner');
    });

    it('does not hand everyone Spellblade when there is no hint', () => {
        const names = ['Aria', 'Borin', 'Cass', 'Dain', 'Esme', 'Fenn', 'Gale', 'Hollis', 'Ivo', 'Jun'];
        const picks = new Set(names.map(n => buildDeterministicCharacter({ name: n, genre: 'fantasy' }).className));
        expect(picks.size).toBeGreaterThan(2);
        const allFantasy = CLASS_KITS.fantasy.map(k => k.className);
        for (const p of picks) expect(allFantasy).toContain(p);
    });

    it('keeps an explicit class/archetype and the Quick Start showcase class', () => {
        expect(buildDeterministicCharacter({ name: 'X', className: 'Necromancer' })).toMatchObject({ className: 'Necromancer', classSource: 'given' });
        expect(buildDeterministicCharacter({ name: 'X', archetype: 'Fixer' }).className).toBe('Fixer');
        expect(buildQuickStartCampaign({ genre: 'fantasy' }).pc.className).toBe('Spellblade');
    });

    it('ST cards get a class from their own description', async () => {
        const draft = await buildCharacterDraftFromSource({
            sourceType: 'st_card',
            sourceData: { name: 'Seraphine', description: '{{char}} is a gentle healer who tends the sick with herbs and potions.' },
            mode: 'as_is',
        });
        expect(draft.className).toBe('Healer');
        expect(draft.classSource).toBe('inferred');
    });
});

describe('Class compiling reads the chat\'s lorebooks', () => {
    it('orders active books first: character, extra books, chat, global', () => {
        const names = resolveActiveLorebookNames({
            character: { avatar: 'Mira.png', data: { extensions: { world: 'Main' } } },
            charLore: [{ name: 'Mira', extraBooks: ['Extra'] }],
            chatBook: 'Chat',
            globalBooks: ['Global', 'Main'],
            available: ['Main', 'Extra', 'Chat', 'Global', 'Other'],
        });
        expect(names).toEqual(['Main', 'Extra', 'Chat', 'Global']);
    });

    it('with no filter, loads the character and global books and the embedded card lorebook', async () => {
        const entries = await loadSelectedLorebookEntries([], true);
        const books = entries.map(e => e.bookName);
        expect(books.slice(0, 2)).toEqual(['Eldoria Classes', 'Global Lore']);
        expect(books).toContain('Mira book');
        expect(entries.some(e => e.content === 'Off')).toBe(false);
    });

    it('with a filter, loads exactly those books', async () => {
        const entries = await loadSelectedLorebookEntries(['B Unrelated'], true);
        expect(entries.map(e => e.bookName)).toEqual(['B Unrelated']);
    });
});
