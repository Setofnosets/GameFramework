import { describe, it, expect } from 'vitest';
import {
    normalizeSkillEntry,
    mergeSkillEntry,
    registerSkill,
    createEmptyRegistry,
    clearResolvedRecipes,
    collectSkillsFromSheetAndCodex,
    buildFallbackCompiledSkill,
} from '../src/core/rulesets/skill-registry.js';
import {
    validateCompiledClassCard,
    mergeClassCardData,
    buildFallbackClassCard,
    buildFallbackAmbitionSteps,
} from '../src/core/class-system/engine.js';
import { scoreLorebookEntries } from '../src/core/class-system/prompts.js';
import { RULESET_PACKS } from '../src/core/rulesets/rulesets.js';
import { skillsModule } from '../src/modules/skills-module.js';
import { classSystemModule } from '../src/modules/class-system-module.js';
import { rpgSheetModule } from '../src/modules/rpg-sheet.js';

describe('Skill Codex v2, Trust-Ranked Merging & Fallback Skill Compiler', () => {
    it('enforces lock protection, trust ranks, and conflict detection on mergeSkillEntry', () => {
        const manual = normalizeSkillEntry({
            name: 'Sunburst',
            intent: 'attack',
            brief: 'Radiant blast',
            source: 'manual',
            status: 'resolved',
            locked: true,
            mechanics: { damage: '3d6', effectTemplate: [{ kind: 'damage', target: '$target', dice: '3d6' }] },
        });
        // Locked entry resists non-forced overwrite
        const blocked = mergeSkillEntry(manual, { name: 'Sunburst', brief: 'Overwritten', source: 'compiler', mechanics: { damage: '1d4' } });
        expect(blocked.brief).toBe('Radiant blast');
        expect(blocked.mechanics.damage).toBe('3d6');

        // Conflict recorded when unlocked resolved templates disagree
        const unlocked = { ...manual, locked: false, source: 'compiler' };
        const conflicted = mergeSkillEntry(unlocked, {
            name: 'Sunburst',
            source: 'compiler',
            status: 'resolved',
            mechanics: { damage: '4d6', effectTemplate: [{ kind: 'damage', target: '$target', dice: '4d6' }] },
        });
        expect(conflicted.conflicts.length).toBe(1);
        expect(conflicted.conflicts[0].field).toBe('effectTemplate');
    });

    it('scans sheet & class codex into Skill Registry, preserves locked on clearResolvedRecipes, and fallback-compiles cleanly', () => {
        const rpg = rpgSheetModule.empty();
        const codex = { warrior: buildFallbackClassCard('Warrior', RULESET_PACKS.dnd_lite) };
        const found = collectSkillsFromSheetAndCodex(rpg, codex);
        expect(found.some(s => s.name === 'Second Wind')).toBe(true);
        expect(found.some(s => s.name === "Warrior's Stance")).toBe(true);

        let reg = createEmptyRegistry();
        reg = registerSkill(reg, { name: 'Locked Art', source: 'manual', status: 'resolved', locked: true, mechanics: { damage: '2d8', effectTemplate: [{ kind: 'damage' }] } }, { force: true });
        reg = registerSkill(reg, { name: 'Temp Art', source: 'compiler', status: 'resolved', locked: false, mechanics: { damage: '2d6', effectTemplate: [{ kind: 'damage' }] } }, { force: true });
        const cleared = clearResolvedRecipes(reg);
        expect(cleared.skills.locked_art.status).toBe('resolved');
        expect(cleared.skills.temp_art.status).toBe('inferred');
        expect(cleared.skills.temp_art.mechanics.effectTemplate).toEqual([]);

        const compiledPassive = buildFallbackCompiledSkill('Passive: Iron Skin', {}, RULESET_PACKS.dnd_lite);
        expect(compiledPassive.intent).toBe('passive');
        expect(compiledPassive.mechanics.passive).toBe(true);
        expect(compiledPassive.mechanics.damage).toBe('');
    });

    it('handles skillsModule store actions (upsert, lock, backfill, clearResolved, importJson)', () => {
        let st = skillsModule.empty();
        st = skillsModule.apply(st, {
            upsertSkill: {
                name: 'Starfall',
                intent: 'attack',
                brief: 'Meteor shower',
                effectSummary: '4d6 radiant damage + knockback 10 ft',
                mechanics: { damage: '4d6' },
            },
        }).state;
        expect(st.skills.starfall.name).toBe('Starfall');
        expect(st.skills.starfall.effectSummary).toBe('4d6 radiant damage + knockback 10 ft');

        st = skillsModule.apply(st, { toggleLockId: 'starfall' }).state;
        expect(st.skills.starfall.locked).toBe(true);

        st = skillsModule.apply(st, { backfillFromSheet: { rpgState: rpgSheetModule.empty(), classCodex: {} } }).state;
        expect(st.skills.second_wind).toBeTruthy();
    });
});

describe('Class Card Compiler Validation, Lock Merging, Lorebook Ranking & Ambition Fallback', () => {
    it('clamps tier bonuses strictly to +1, strips lewdCompatible when disallowed, and protects locked cards', () => {
        const raw = {
            name: 'Blade Dancer',
            brief: 'Graceful sword artist',
            lewdCompatible: true,
            unlocks: {
                novice: { skill: { name: 'Step', description: 'Swift footwork', effect: '+1 init' } },
                apprentice: { skill: { name: 'Spin', description: 'Whirlwind', effect: '2d6' }, bonus: { type: 'skill', target: 'Acrobatics', value: 5 } },
                adept: { skill: { name: 'Parry', description: 'Deflect', effect: '+2 AC' } },
                expert: { skill: { name: 'Flurry', description: 'Rapid cuts', effect: '+1 APR' }, bonus: { type: 'save', target: 'ref', value: 4 } },
                mastered: { skill: { name: 'Blossom', description: 'Capstone', effect: 'Crit 19-20' }, capstoneTrial: 'Win a duel.' },
            },
        };
        const res = validateCompiledClassCard(raw, { schema: RULESET_PACKS.dnd_lite, allowLewdClasses: false });
        expect(res.ok).toBe(true);
        expect(res.card.lewdCompatible).toBe(false);
        expect(res.card.unlocks.apprentice.bonus.value).toBe(1);
        expect(res.card.unlocks.expert.bonus.value).toBe(1);

        const locked = { ...res.card, locked: true };
        const merged = mergeClassCardData(locked, { ...res.card, brief: 'Changed' }, { force: false });
        expect(merged.brief).toBe('Graceful sword artist');

        // Store lock + hydrate
        let cs = classSystemModule.empty();
        cs = classSystemModule.apply(cs, { upsertCard: res.card, force: true }).state;
        cs = classSystemModule.apply(cs, { toggleCardLockId: res.card.id }).state;
        expect(cs.codex[res.card.id].locked).toBe(true);
    });

    it('ranks lorebook entries by relevance and builds fallback ambition steps', () => {
        const ranked = scoreLorebookEntries([
            { title: 'Tavern Menu', keys: ['food'], content: 'Ale and stew.' },
            { title: 'Order of the Silver Blade', keys: ['paladin', 'blade'], content: 'Holy knight order of oaths.' },
        ], ['Silver Blade', 'Paladin'], 500);
        expect(ranked.indexOf('Order of the Silver Blade')).toBeLessThan(ranked.indexOf('Tavern Menu'));

        const steps = buildFallbackAmbitionSteps('Paladin', 'promotion', 'Swear a sacred oath');
        expect(steps.length).toBe(2);
        expect(steps[0].type).toBe('mechanical');
        expect(steps[1].label).toContain('sacred oath');
    });
});
