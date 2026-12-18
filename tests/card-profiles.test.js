import { describe, it, expect } from 'vitest';
import {
    resolveCardProfile,
    normalizeCardProfile,
    normalizeCardOverrides,
    profileFromLegacySections,
    legacySectionsFromProfile,
    blockFlags,
    isBlockOn,
    aiBlockedFields,
    unitPools,
    applyPoolChange,
    pruneRpgSheetClerkSchema,
    clerkUnitSnapshot,
    combatVitalsWarning,
    CARD_BLOCK_IDS,
    CARD_PROFILE_PRESETS,
} from '../src/core/entities/card-profiles.js';
import { RULESET_PACKS, normalizeCustomRuleset, DEFAULT_SHEET_SECTIONS } from '../src/core/rulesets/rulesets.js';
import { rpgSheetModule, createDefaultPc } from '../src/modules/rpg-sheet.js';
import { buildClerkMessages } from '../src/modules/clerk-protocol.js';
import { createDefaultConfig } from '../src/core/config/blueprints.js';
import { LEGACY_SECTION_KEYS } from '../src/core/entities/card-profiles.js';

const withProfile = (base, cardProfile) => ({ ...RULESET_PACKS[base], cardProfile });

function rpgConfig(schema = null) {
    const cfg = createDefaultConfig('full_rpg');
    if (schema) {
        cfg.rpg = { ...(cfg.rpg || {}), rulesetId: schema.id, customSchemas: { [schema.id]: schema } };
    }
    return cfg;
}

function sheetState(pcPatch = {}) {
    const st = rpgSheetModule.empty();
    Object.assign(st.pc, pcPatch);
    return st;
}

function clerkSystemPrompt(cfg, rpgState) {
    return buildClerkMessages({ config: cfg, state: { rpgSheet: rpgState } })[0].content;
}

function clerkSnapshot(cfg, rpgState) {
    const user = buildClerkMessages({ config: cfg, state: { rpgSheet: rpgState } })[1].content;
    return JSON.parse(user.split('\n')[1]);
}

describe('card profile resolution', () => {
    it('legacy keys mirror DEFAULT_SHEET_SECTIONS', () => {
        expect([...LEGACY_SECTION_KEYS].sort()).toEqual(Object.keys(DEFAULT_SHEET_SECTIONS).sort());
    });

    it('a schema without cardProfile resolves to the legacy full profile', () => {
        const p = resolveCardProfile(RULESET_PACKS.dnd_lite);
        expect(p.preset).toBe('full');
        expect(p.legacy).toBe(true);
        for (const id of CARD_BLOCK_IDS) expect(isBlockOn(p, id, 'show')).toBe(true);
        expect(p.vitals.hp).toEqual({ on: true, label: 'HP', short: 'HP' });
        expect(p.vitals.willpower.short).toBe('WP');
    });

    it('maps legacy sections toggles onto blocks (off = hidden, not injected, not AI-updatable)', () => {
        const p = resolveCardProfile(RULESET_PACKS.narrative_lite);
        expect(isBlockOn(p, 'spells', 'show')).toBe(false);
        expect(isBlockOn(p, 'spells', 'inject')).toBe(false);
        expect(isBlockOn(p, 'hitDice', 'aiUpdate')).toBe(false);
        expect(isBlockOn(p, 'saves', 'inject')).toBe(true);
        const round = legacySectionsFromProfile(profileFromLegacySections(RULESET_PACKS.narrative_lite.sections));
        expect(round).toEqual({ ...DEFAULT_SHEET_SECTIONS, ...RULESET_PACKS.narrative_lite.sections });
    });

    it('built-in presets enable the documented blocks', () => {
        const lite = resolveCardProfile(withProfile('dnd_lite', { preset: 'lite_rpg' }));
        expect(lite.legacy).toBe(false);
        for (const id of ['identity', 'levelXp', 'vitals', 'attributes', 'skills', 'abilities', 'statuses']) {
            expect(isBlockOn(lite, id)).toBe(true);
        }
        for (const id of ['saves', 'spells', 'gear', 'hitDice', 'traits']) expect(isBlockOn(lite, id)).toBe(false);

        const narr = resolveCardProfile(withProfile('dnd_lite', { preset: 'narrative' }));
        for (const id of ['identity', 'sections', 'statuses']) expect(isBlockOn(narr, id)).toBe(true);
        for (const id of ['levelXp', 'vitals', 'attributes', 'saves', 'skills', 'combatLines', 'classInfo']) expect(isBlockOn(narr, id)).toBe(false);
        expect(Object.keys(CARD_PROFILE_PRESETS)).toEqual(['full', 'lite_rpg', 'narrative', 'custom']);
    });

    it('custom profiles start from their base and apply per-block switches', () => {
        const p = resolveCardProfile(withProfile('dnd_lite', {
            preset: 'custom',
            basedOn: 'lite_rpg',
            blocks: { traits: { show: true, inject: true, aiUpdate: false }, skills: { inject: false } },
        }));
        expect(isBlockOn(p, 'traits', 'show')).toBe(true);
        expect(isBlockOn(p, 'traits', 'aiUpdate')).toBe(false);
        expect(isBlockOn(p, 'skills', 'show')).toBe(true);
        expect(isBlockOn(p, 'skills', 'inject')).toBe(false);
        expect(isBlockOn(p, 'saves')).toBe(false);
    });

    it('per-character overrides beat the system profile', () => {
        const schema = withProfile('dnd_lite', { preset: 'full' });
        const unit = { cardOverrides: { preset: 'narrative', blocks: { vitals: { show: true, inject: true } }, vitals: { hp: { label: 'Stress' } } } };
        const p = resolveCardProfile(schema, unit);
        expect(p.preset).toBe('narrative');
        expect(isBlockOn(p, 'attributes')).toBe(false);
        expect(isBlockOn(p, 'vitals', 'inject')).toBe(true);
        expect(isBlockOn(p, 'vitals', 'aiUpdate')).toBe(false);
        expect(p.vitals.hp.label).toBe('Stress');
        expect(p.vitals.hp.short).toBe('Stress');
        // Overrides on a legacy schema make the profile non-legacy.
        expect(resolveCardProfile(RULESET_PACKS.dnd_lite, { cardOverrides: { blocks: { gear: { show: false } } } }).legacy).toBe(false);
        expect(resolveCardProfile(RULESET_PACKS.dnd_lite, { cardOverrides: {} }).legacy).toBe(true);
    });

    it('hides Level & XP when the system has no advancement', () => {
        const p = resolveCardProfile({ ...RULESET_PACKS.dnd_lite, advancement: { mode: 'none' } });
        expect(isBlockOn(p, 'levelXp', 'show')).toBe(false);
        expect(isBlockOn(p, 'levelXp', 'inject')).toBe(false);
        expect(isBlockOn(resolveCardProfile({ ...RULESET_PACKS.dnd_lite, advancement: { mode: 'milestone' } }), 'levelXp')).toBe(true);
        expect(isBlockOn(resolveCardProfile(RULESET_PACKS.dnd_lite), 'levelXp')).toBe(true);
    });

    it('normalizes junk safely', () => {
        const p = normalizeCardProfile({ preset: 'nope', blocks: { __proto__: { show: true }, bogus: {}, saves: { show: 'yes' } }, vitals: { hp: { label: '   ' } }, resources: ['Stress', { label: 'Stress' }, { id: 'hp' }, null] });
        expect(p.preset).toBe('full');
        expect(p.blocks.saves.show).toBe(true);
        expect(p.blocks.bogus).toBeUndefined();
        expect(p.vitals.hp.label).toBe('HP');
        expect(p.resources).toEqual([{ id: 'stress', label: 'Stress', max: 10, start: 0 }]);
        expect(normalizeCardOverrides({ preset: 'custom', blocks: { nope: { show: true } } })).toBeNull();
    });

    it('normalizeCustomRuleset keeps and cleans a cardProfile', () => {
        const rs = normalizeCustomRuleset({ name: 'Horror', cardProfile: { preset: 'narrative', resources: [{ label: 'Sanity', max: 5, start: 5 }] } });
        expect(rs.cardProfile.preset).toBe('narrative');
        expect(rs.cardProfile.resources[0]).toEqual({ id: 'sanity', label: 'Sanity', max: 5, start: 5 });
        expect(normalizeCustomRuleset({ name: 'Plain' }).cardProfile).toBeUndefined();
    });

    it('AI-blocked fields follow aiUpdate (nothing blocked for legacy profiles)', () => {
        expect(aiBlockedFields(resolveCardProfile(RULESET_PACKS.narrative_lite)).size).toBe(0);
        const p = resolveCardProfile(withProfile('dnd_lite', { preset: 'custom', blocks: { vitals: { aiUpdate: true } }, vitals: { willpower: { on: false } } }));
        const blocked = aiBlockedFields(p);
        expect(blocked.has('willpower')).toBe(true);
        expect(blocked.has('hp')).toBe(false);
        expect(blockFlags(p, 'show').willpower).toBe(false);
        expect(blockFlags(p, 'show').hp).toBe(true);
    });
});

describe('custom resource pools', () => {
    const schema = withProfile('dnd_lite', { preset: 'full', resources: [{ id: 'stress', label: 'Stress', max: 6, start: 0 }] });

    it('lists defined pools plus one-off pools stored on the unit', () => {
        const p = resolveCardProfile(schema);
        const pools = unitPools({ customPools: { ammo: { label: 'Ammo', cur: 3, max: 12 } } }, p);
        expect(pools.map(x => `${x.label} ${x.cur}/${x.max}`)).toEqual(['Stress 0/6', 'Ammo 3/12']);
    });

    it('applies deltas and sets with clamping, by id or label', () => {
        const p = resolveCardProfile(schema);
        const u = {};
        expect(applyPoolChange(u, p, { pool: 'Stress', delta: 4 })).toMatchObject({ ok: true, from: 0, to: 4 });
        expect(applyPoolChange(u, p, { pool: 'stress', delta: 10 }).to).toBe(6);
        expect(applyPoolChange(u, p, { pool: 'stress', set: -2 }).to).toBe(0);
        expect(applyPoolChange(u, p, { pool: 'mana', delta: 1 }).ok).toBe(false);
        expect(u.customPools.stress).toEqual({ label: 'Stress', cur: 0, max: 6 });
    });

    it('rpgSheet.poolDeltas updates pools (Clerk allowed unless resources are not AI-updatable)', () => {
        const cfg = rpgConfig(schema);
        let st = rpgSheetModule.apply(rpgSheetModule.empty(), { poolDeltas: [{ unit: 'pc', pool: 'stress', delta: 2, reason: 'ambush' }] }, { config: cfg, source: 'clerk' }).state;
        expect(st.pc.customPools.stress.cur).toBe(2);

        const locked = { ...schema, cardProfile: { ...schema.cardProfile, blocks: { resources: { show: true, inject: true, aiUpdate: false } } } };
        const res = rpgSheetModule.apply(st, { poolDeltas: [{ pool: 'stress', delta: 2 }] }, { config: rpgConfig(locked), source: 'clerk' });
        expect(res.state.pc.customPools.stress.cur).toBe(2);
        expect(res.notes.join(' ')).toMatch(/not AI-updatable/);
        // The player can always change them.
        st = rpgSheetModule.apply(st, { poolDeltas: [{ pool: 'stress', set: 5 }] }, { config: rpgConfig(locked), source: 'user' }).state;
        expect(st.pc.customPools.stress.cur).toBe(5);
    });
});

describe('prompt projection follows the profile', () => {
    it('legacy schemas render exactly like before', () => {
        const st = sheetState({ name: 'Mira', species: 'Elf', className: 'Rogue', pendingLevelUp: true });
        st.party.bo = { ...createDefaultPc('Bo'), name: 'Bo', species: '', className: 'Companion', ac: 12 };
        const out = rpgSheetModule.projectForPrompt(st, { schema: RULESET_PACKS.dnd_lite, config: rpgConfig() });
        const lines = out.fullText.split('\n');
        expect(lines[1]).toBe('Mira (Lv.1 Elf Rogue): HP 25/25 | WP 20/20 | AC 11 [LEVEL UP READY]');
        expect(out.fullText).toContain('Attr: STR 14 (+2)');
        expect(out.fullText).toContain('Saves: fort +2 | ref +2 | will +2');
        expect(out.fullText).toContain('HD: d10 (1/1)');
        expect(out.fullText).toContain('- Ally Bo (Companion): HP 25/25 | WP 20/20 | AC 12');
        const plain = rpgSheetModule.projectForPrompt(sheetState(), { schema: RULESET_PACKS.dnd_lite, config: rpgConfig() });
        expect(plain.fullText.split('\n')[1]).toBe('Hero (Lv.1 ): HP 25/25 | WP 20/20 | AC 11');
        expect(plain.compactText).toBe('<RPG_Sheet>Hero (Lv.1 ): HP 25/25 | WP 20/20 | AC 11\nSTR 14 (+2), DEX 12 (+1), CON 14 (+2), INT 10 (+0), WIS 12 (+1), CHA 10 (+0)</RPG_Sheet>');
    });

    it('legacy section toggles still omit those lines', () => {
        const out = rpgSheetModule.projectForPrompt(sheetState(), { schema: RULESET_PACKS.narrative_lite, config: rpgConfig() });
        expect(out.fullText).not.toContain('Spells:');
        expect(out.fullText).not.toContain('HD:');
    });

    it('omits hidden blocks from the prompt (data kept)', () => {
        const schema = withProfile('dnd_lite', { preset: 'narrative' });
        const st = sheetState({ name: 'Mira', sections: { goals: ['Find her brother'] }, statuses: ['Shaken'] });
        const out = rpgSheetModule.projectForPrompt(st, { schema, config: rpgConfig(schema) });
        expect(out.fullText.split('\n')[1]).toBe('Mira');
        expect(out.fullText).toContain('Goals: Find her brother');
        expect(out.fullText).toContain('Status: Shaken');
        for (const s of ['Attr:', 'Saves:', 'Skills:', 'Traits:', 'Abilities:', 'Spells:', 'HD:', 'HP ', 'Lv.', 'AC ']) {
            expect(out.fullText).not.toContain(s);
        }
        expect(st.pc.attributes.STR).toBe(14);
    });

    it('renamed vitals appear under their new names', () => {
        const schema = withProfile('dnd_lite', { preset: 'full', vitals: { hp: { label: 'Stamina' }, willpower: { label: 'Sanity' } } });
        const out = rpgSheetModule.projectForPrompt(sheetState(), { schema, config: rpgConfig(schema) });
        expect(out.fullText.split('\n')[1]).toBe('Hero (Lv.1 ): Stamina 25/25 | Sanity 20/20 | AC 11');
    });

    it('a single vital can be turned off', () => {
        const schema = withProfile('dnd_lite', { preset: 'full', vitals: { willpower: { on: false } } });
        const out = rpgSheetModule.projectForPrompt(sheetState(), { schema, config: rpgConfig(schema) });
        expect(out.fullText.split('\n')[1]).toBe('Hero (Lv.1 ): HP 25/25 | AC 11');
    });

    it('shows custom resources and hides Level & XP when advancement is none', () => {
        const schema = { ...withProfile('dnd_lite', { preset: 'full', resources: [{ id: 'stress', label: 'Stress', max: 6 }] }), advancement: { mode: 'none' } };
        const st = sheetState({ pendingLevelUp: true, customPools: { stress: { label: 'Stress', cur: 2, max: 6 } } });
        const out = rpgSheetModule.projectForPrompt(st, { schema, config: rpgConfig(schema) });
        expect(out.fullText).toContain('Resources: Stress 2/6');
        expect(out.fullText).not.toContain('Lv.');
        expect(out.fullText).not.toContain('LEVEL UP');
    });

    it('per-character overrides change only that character', () => {
        const schema = withProfile('dnd_lite', { preset: 'full' });
        const st = sheetState({ cardOverrides: { blocks: { attributes: { inject: false } } } });
        const out = rpgSheetModule.projectForPrompt(st, { schema, config: rpgConfig(schema) });
        expect(out.fullText).not.toContain('Attr:');
        expect(out.fullText).toContain('Saves:');
    });

    it('hidden quests are not injected', () => {
        const schema = withProfile('dnd_lite', { preset: 'custom', blocks: { quests: { inject: false } } });
        const st = sheetState();
        st.quests = [{ id: 'q', title: 'Find the key', status: 'active' }];
        expect(rpgSheetModule.projectForPrompt(st, { schema, config: rpgConfig(schema) }).fullText).not.toContain('Find the key');
        expect(rpgSheetModule.projectForPrompt(st, { schema: RULESET_PACKS.dnd_lite, config: rpgConfig() }).fullText).toContain('Find the key');
    });
});

describe('Clerk schema follows the profile', () => {
    it('legacy profile leaves the rpgSheet schema untouched', () => {
        const prompt = clerkSystemPrompt(rpgConfig(), sheetState());
        for (const k of ['"hp": 25', '"willpower": 20', '"statuses"', '"traits"', '"abilities"', '"awardXp": 0', '"questsAdd"', '"questsUpdate"']) {
            expect(prompt).toContain(k);
        }
        expect(prompt).toContain('rpgSheet.pc.abilities replaces the whole list');
        expect(prompt).not.toContain('poolDeltas');
    });

    it('omits blocks that are hidden or not AI-updatable', () => {
        const schema = withProfile('dnd_lite', { preset: 'narrative' });
        const prompt = clerkSystemPrompt(rpgConfig(schema), sheetState());
        const part = prompt.slice(prompt.indexOf('"rpgSheet"'));
        expect(part).toContain('"statuses"');
        expect(part).not.toContain('"hp"');
        expect(part).not.toContain('"willpower"');
        expect(part).not.toContain('"traits"');
        expect(part).not.toContain('"abilities"');
        expect(part).not.toContain('"awardXp"');
        expect(part).toContain('"sections"');
        expect(prompt).not.toContain('rpgSheet.pc.abilities replaces the whole list');
    });

    it('removes the pc object entirely when nothing in it is updatable and keeps valid-looking JSON', () => {
        const text = `"rpgSheet": {
  "pc": {
    "hp": 25,
    "willpower": 20,
    "statuses": [],
    "traits": [],
    "abilities": []
  },
  "awardXp": 0,
  "questsAdd": [],
  "questsUpdate": []
}`;
        const p = resolveCardProfile(withProfile('dnd_lite', { preset: 'custom', basedOn: 'narrative', blocks: { statuses: { aiUpdate: false }, sections: { aiUpdate: false } } }));
        const out = pruneRpgSheetClerkSchema(text, p, ['"poolDeltas": []']);
        expect(out).not.toContain('"pc"');
        expect(out).toBe('"rpgSheet": {\n  "questsAdd": [],\n  "questsUpdate": [],\n  "poolDeltas": []\n}');
    });

    it('adds poolDeltas and rename hints for custom resources / renamed vitals', () => {
        const schema = withProfile('dnd_lite', { preset: 'full', vitals: { willpower: { label: 'Sanity' } }, resources: [{ id: 'stress', label: 'Stress', max: 6 }] });
        const prompt = clerkSystemPrompt(rpgConfig(schema), sheetState());
        expect(prompt).toContain('"poolDeltas": [{ "unit": "pc", "pool": "stress"');
        expect(prompt).toContain('rpgSheet.pc.willpower tracks "Sanity"');
        expect(prompt).toContain('stress = Stress (0/6)');
    });

    it('trims hidden blocks from the Clerk snapshot only for explicit profiles', () => {
        const legacySnap = clerkSnapshot(rpgConfig(), sheetState());
        expect(legacySnap.rpgSheet.pc.spellSlots).toBeDefined();
        const schema = withProfile('dnd_lite', { preset: 'narrative' });
        const snap = clerkSnapshot(rpgConfig(schema), sheetState({ cardOverrides: { blocks: {} } }));
        expect(snap.rpgSheet.pc.spellSlots).toBeUndefined();
        expect(snap.rpgSheet.pc.attributes).toBeUndefined();
        expect(snap.rpgSheet.pc.statuses).toBeDefined();
        expect(snap.rpgSheet.pc.name).toBe('Hero');
        expect(clerkUnitSnapshot(null, null)).toBeNull();
    });

    it('the reducer ignores AI writes to blocks that are not AI-updatable', () => {
        const schema = withProfile('dnd_lite', { preset: 'narrative' });
        const cfg = rpgConfig(schema);
        const res = rpgSheetModule.apply(sheetState(), {
            pc: { hp: 3, traits: [{ name: 'Brave' }], statuses: ['Tired'], sections: { goals: ['Escape'], likes: [] } },
            awardXp: 50,
        }, { config: cfg, source: 'clerk' });
        expect(res.state.pc.hp).toBe(25);
        expect(res.state.pc.traits[0].name).toBe('Determined');
        expect(res.state.pc.statuses).toEqual(['Tired']);
        expect(res.state.pc.sections.goals).toEqual(['Escape']);
        expect(res.state.pc.xp).toBe(0);
        // Legacy systems accept everything, exactly like before.
        const legacy = rpgSheetModule.apply(sheetState(), { pc: { hp: 3 }, awardXp: 50 }, { config: rpgConfig(), source: 'clerk' });
        expect(legacy.state.pc.hp).toBe(3);
        expect(legacy.state.pc.xp).toBe(50);
    });

    it('Clerk section updates merge instead of wiping the other sections', () => {
        const schema = withProfile('dnd_lite', { preset: 'narrative' });
        const st = sheetState({ sections: { goals: ['Escape'], fears: ['Fire'] } });
        const res = rpgSheetModule.apply(st, { pc: { sections: { likes: ['Tea'], goals: [] } } }, { config: rpgConfig(schema), source: 'clerk' });
        expect(res.state.pc.sections).toEqual({ goals: ['Escape'], fears: ['Fire'], likes: ['Tea'] });
    });

    it('cardOverrides are user-only and survive party edits', () => {
        const cfg = rpgConfig();
        let st = rpgSheetModule.apply(sheetState(), { pc: { cardOverrides: { preset: 'lite_rpg' } } }, { config: cfg, source: 'clerk' }).state;
        expect(st.pc.cardOverrides).toBeUndefined();
        st = rpgSheetModule.apply(st, { pc: { cardOverrides: { preset: 'lite_rpg' } } }, { config: cfg, source: 'user' }).state;
        expect(st.pc.cardOverrides).toEqual({ preset: 'lite_rpg' });
        st = rpgSheetModule.apply(st, { partyAdd: [{ name: 'Bo', customPools: { ammo: { label: 'Ammo', cur: 1, max: 6 } }, cardOverrides: { blocks: { saves: { show: false } } } }] }, { config: cfg, source: 'user' }).state;
        expect(st.party.bo.customPools.ammo.cur).toBe(1);
        expect(st.party.bo.cardOverrides.blocks.saves.show).toBe(false);
        const plain = rpgSheetModule.apply(sheetState(), { partyAdd: [{ name: 'Cy' }] }, { config: cfg }).state;
        expect('customPools' in plain.party.cy).toBe(false);
        expect('cardOverrides' in plain.party.cy).toBe(false);
    });
});

describe('combat safety', () => {
    it('warns when combat is on and vitals are hidden', () => {
        const cfg = rpgConfig();
        cfg.modules.combat = true;
        expect(combatVitalsWarning(cfg, RULESET_PACKS.dnd_lite)).toBe('');
        const msg = combatVitalsWarning(cfg, withProfile('dnd_lite', { preset: 'narrative' }));
        expect(msg).toContain('HP and Willpower');
        expect(msg).toMatch(/still tracks/);
        cfg.modules.combat = false;
        expect(combatVitalsWarning(cfg, withProfile('dnd_lite', { preset: 'narrative' }))).toBe('');
    });

    it('combat writeback still updates HP when vitals are hidden', () => {
        const res = rpgSheetModule.apply(sheetState(), { combatWriteback: { unitsFinal: [{ id: 'pc', hp: 7, maxHp: 25, willpower: 4 }] } }, { config: rpgConfig(withProfile('dnd_lite', { preset: 'narrative' })), source: 'clerk' });
        expect(res.state.pc.hp).toBe(7);
        expect(res.state.pc.willpower).toBe(4);
    });
});

describe('profiles travel with library characters and cartridges', () => {
    it('saves cardOverrides and custom pools with library characters and restores them', async () => {
        const { extractCharacterFromSheetUnit, libraryRecordToSheetUnit, createLibraryCharacterRecord } = await import('../src/core/entities/character-library.js');
        const unit = { ...createDefaultPc('Mira'), cardOverrides: { preset: 'narrative' }, customPools: { stress: { label: 'Stress', cur: 2, max: 6 } } };
        const rec = extractCharacterFromSheetUnit(unit, { includeBuildSnapshot: true });
        expect(rec.cardOverrides).toEqual({ preset: 'narrative' });
        expect(rec.customPools.stress.max).toBe(6);
        const back = libraryRecordToSheetUnit(rec, { schema: RULESET_PACKS.dnd_lite });
        expect(back.cardOverrides).toEqual({ preset: 'narrative' });
        expect(back.customPools.stress.cur).toBe(2);
        // Records without them keep their old shape.
        const plain = createLibraryCharacterRecord({ name: 'Plain' });
        expect('cardOverrides' in plain).toBe(false);
        expect('customPools' in plain).toBe(false);
    });

    it('cartridge export carries the system card profile inside rpg.customSchemas', async () => {
        const { exportCartridge } = await import('../src/core/config/cartridges.js');
        const schema = normalizeCustomRuleset({ name: 'Noir', cardProfile: { preset: 'narrative', vitals: { willpower: { label: 'Nerve' } } } });
        const cfg = rpgConfig(schema);
        const cart = exportCartridge({ config: cfg, groups: ['rpgCombat'] });
        const json = JSON.stringify(cart);
        expect(json).toContain('"cardProfile"');
        expect(json).toContain('Nerve');
    });
});
