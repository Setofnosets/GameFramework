/**
 * Presets with the RPG Sheet off (Narrative Adventure, Lite RP, ...) must not track or mention XP and
 * levels. The rpgSheet slice always exists in the store, so its default level 1 PC must not leak out.
 */
import { describe, it, expect } from 'vitest';
import { BLUEPRINTS, createDefaultConfig } from '../src/core/config/blueprints.js';
import { buildClerkMessages } from '../src/modules/clerk-protocol.js';
import { buildCompanionMessages } from '../src/modules/companion-protocol.js';
import { resolveBranchActorSummary } from '../src/core/decisions/decisions.js';
import { dropXpTrackerSpawns } from '../src/modules/custom-trackers.js';
import { RULESET_PACKS, normalizeCustomRuleset } from '../src/core/rulesets/rulesets.js';
import { composePromptZones } from '../src/core/prompt/composer.js';
import { NO_XP_RULE, isXpFreeStory, stripXpFromChat, stripXpFromStatusLines } from '../src/core/prompt/no-xp.js';
import { rpgSheetModule } from '../src/modules/rpg-sheet.js';

const NON_RPG = Object.keys(BLUEPRINTS).filter(id => !BLUEPRINTS[id].modules.rpgSheet);

function sheetState() {
    const s = rpgSheetModule.empty();
    Object.assign(s.pc, { name: 'Mira', level: 7, xp: 340, className: 'Rogue', bio: 'A smuggler.', statuses: [{ name: 'Tired' }] });
    s.party = { bo: { name: 'Bo', level: 5, className: 'Fighter', hp: 9, maxHp: 9 } };
    s.quests = [{ title: 'Old RPG quest', status: 'active' }];
    return s;
}

describe('non-RPG presets do not track XP or levels', () => {
    it('covers Narrative Adventure', () => expect(NON_RPG).toContain('narrative_adventure'));

    it.each(NON_RPG)('%s: Clerk is never asked for XP or sent the sheet', (id) => {
        const [sys, user] = buildClerkMessages({ config: createDefaultConfig(id), state: { rpgSheet: sheetState() }, latestAssistantText: 'She wins.' });
        expect(sys.content).not.toMatch(/awardXp|proposeLevelUp|"rpgSheet"/);
        expect(user.content).not.toMatch(/"level"|"xp"/);
    });

    it.each(NON_RPG)('%s: Companion sees the narrative card, not the sheet', (id) => {
        const msgs = buildCompanionMessages({ question: 'Status?', state: { rpgSheet: sheetState() }, config: createDefaultConfig(id) });
        const snap = msgs.find(m => m.content.startsWith('LIVE STATE SNAPSHOT')).content;
        expect(snap).toContain('Mira');
        expect(snap).toContain('A smuggler.');
        expect(snap).toContain('Tired');
        expect(snap).not.toMatch(/"level"|"hp"|className|Second Wind|Old RPG quest/);
        expect(msgs[0].content).toContain('no XP');
        expect(msgs[0].content).not.toMatch(/setClass|adjustCurrency/);
    });

    it('Full RPG: Companion still sees level and can set a class', () => {
        const msgs = buildCompanionMessages({ question: 'Status?', state: { rpgSheet: sheetState() }, config: createDefaultConfig('full_rpg') });
        expect(msgs[1].content).toContain('"level":7');
        expect(msgs[1].content).toContain('Old RPG quest');
        expect(msgs[0].content).toContain('setClass');
    });

    it.each(NON_RPG)('%s: branch resolver gets no level or stats for the PC or a companion', (id) => {
        const config = createDefaultConfig(id);
        const state = { rpgSheet: sheetState(), world: { pc: { outfit: 'Grey coat' } } };
        const pc = resolveBranchActorSummary({ who: 'PC', state, config });
        expect(pc).toMatchObject({ role: 'PC', name: 'Mira', bio: 'A smuggler.', statuses: ['Tired'], outfit: 'Grey coat' });
        for (const u of [pc, resolveBranchActorSummary({ who: 'Bo', state, config })]) {
            for (const k of ['level', 'className', 'hp', 'willpower', 'attributes', 'skills']) expect(u).not.toHaveProperty(k);
        }
        const fresh = resolveBranchActorSummary({ who: 'PC', state: { rpgSheet: rpgSheetModule.empty() }, userName: 'Arlen', config });
        expect(fresh.name).toBe('Arlen');
    });

    it('a fight recorded with the sheet off syncs HP but earns no XP', () => {
        const wb = { outcome: 'victory', enemies: [{ tier: 'boss', defeated: true }], unitsFinal: [{ id: 'pc', hp: 7, maxHp: 25 }] };
        const schema = normalizeCustomRuleset({
            ...RULESET_PACKS.dnd_lite, name: 'Combat XP', advancement: { mode: 'xp_levels', xp: { sources: { combat: true } } },
        });
        const start = rpgSheetModule.apply(null, { applySchema: schema }, { source: 'user' }).state;
        expect(rpgSheetModule.apply(start, { combatWriteback: wb }, { source: 'user' }).state.pc.xp).toBeGreaterThan(0);
        const { state } = rpgSheetModule.apply(start, { combatWriteback: { ...wb, skipAdvancement: true } }, { source: 'user' });
        expect(state.pc.xp).toBe(0);
        expect(state.pc.hp).toBe(7);
    });
});

describe('AI-made XP trackers', () => {
    const spawn = (...spawnTrackers) => dropXpTrackerSpawns({ spawnTrackers });

    it.each(['XP', 'Experience Points', 'Character Level', 'Level & XP', 'XP / Level Progress', 'Level Up'])('drops "%s"', (name) => {
        const { delta, notes } = spawn({ name, fields: [{ id: 'v', label: 'Value' }] });
        expect(delta.spawnTrackers).toEqual([]);
        expect(notes[0]).toMatch(/^Skipped/);
    });

    it('drops XP and level fields from a mixed tracker, or all of it when nothing else is left', () => {
        const mixed = spawn({ name: 'Growth', fields: [{ id: 'xp', label: 'XP' }, { id: 'level', label: 'Level' }, { id: 'focus', label: 'Focus' }] });
        expect(mixed.delta.spawnTrackers[0].fields.map(f => f.id)).toEqual(['focus']);
        expect(spawn({ name: 'Growth', fields: [{ id: 'xp' }, { id: 'level' }] }).delta.spawnTrackers).toEqual([]);
    });

    it('keeps story trackers that only sound similar', () => {
        const list = [
            { name: 'Heist', fields: [{ id: 'alert', label: 'Alarm Level' }] },
            { name: 'Threat Level', fields: [{ id: 'level', label: 'Level' }] },
            { name: 'Experiment Log', kind: 'text' },
        ];
        expect(spawn(...list).delta.spawnTrackers).toEqual(list);
    });
});

describe('XP in the story footer', () => {
    it.each(['lite_rp', 'narrative_adventure', 'narrator_companion'])('%s: tells the narrator there is no XP', (id) => {
        expect(composePromptZones({ config: createDefaultConfig(id) }).staticText).toContain(NO_XP_RULE);
    });

    it('stays out of games that use levels: RPG, scripts, MVU or the player\'s own XP tracker', () => {
        expect(composePromptZones({ config: createDefaultConfig('full_rpg') }).staticText).not.toContain(NO_XP_RULE);
        expect(isXpFreeStory(createDefaultConfig('scripted_game'))).toBe(false);
        const mvu = createDefaultConfig('narrative_adventure');
        mvu.scripts.mvuCoexistence = true;
        expect(isXpFreeStory(mvu)).toBe(false);
        const own = createDefaultConfig('narrative_adventure');
        own.customTrackers.schemas = [{ id: 'xp', name: 'XP', fields: [{ id: 'v', label: 'Value', type: 'number' }] }];
        expect(isXpFreeStory(own)).toBe(false);
    });

    it.each([
        ['Day 2, 9 PM | Docks | Level 3 | XP: 120/300', 'Day 2, 9 PM | Docks'],
        ['[Time: 9 PM | Location: Docks | XP: 120/300]', '[Time: 9 PM | Location: Docks]'],
        ['<small>📍 Docks • ⭐ Lv. 3 (120/300 XP) • 🕘 9 PM</small>', '<small>📍 Docks • 🕘 9 PM</small>'],
        ['**Time:** 9 PM | **XP:** 1,250 | **Location:** Docks', '**Time:** 9 PM | **Location:** Docks'],
        ['XP: 40 | Location: Docks', 'Location: Docks'],
        ['Location: Docks\n**Level:** 3\n- XP: 120/300\nTime: 9 PM', 'Location: Docks\nTime: 9 PM'],
        ['Level 2 | +20 XP', ''],
    ])('cleans %j', (from, to) => expect(stripXpFromStatusLines(from)).toBe(to));

    it.each([
        'She had ten years of experience and 3 knives.',
        'They took the lift to level 3.',
        'Location: Level 3 Parking | Time: 9 PM',
        'Alarm Level: 3 | Time: 9 PM',
        'Time: 9 PM | Location: Docks',
    ])('leaves %j alone', (s) => expect(stripXpFromStatusLines(s)).toBe(s));

    it('changes only narrator messages, without editing the originals', () => {
        const chat = [{ is_user: true, mes: 'XP: 5' }, { is_user: false, mes: 'Hi.\nDocks | XP: 5' }];
        const out = stripXpFromChat(chat);
        expect(out[0]).toBe(chat[0]);
        expect(out[1].mes).toBe('Hi.\nDocks');
        expect(chat[1].mes).toContain('XP: 5');
    });
});
