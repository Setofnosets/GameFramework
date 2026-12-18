import { describe, it, expect } from 'vitest';
import { rpgSheetModule, resolveAdvancementRules } from '../src/modules/rpg-sheet.js';
import { RULESET_PACKS, normalizeCustomRuleset } from '../src/core/rulesets/rulesets.js';
import { getAdvancementPreset } from '../src/core/rulesets/advancement.js';
import { classSystemModule } from '../src/modules/class-system-module.js';
import { applyMasteryTick, applyCombatMasteryTick, createEmptyClassState } from '../src/core/class-system/engine.js';
import { resolveTickAmount, scaleTick, encounterUseTicks, MASTERY_TICK_SIZES } from '../src/core/rulesets/mastery-tick.js';

const user = { source: 'user' };
const clerk = { source: 'clerk' };

function schemaWith(advancement, extra = {}) {
    return normalizeCustomRuleset({ ...RULESET_PACKS.dnd_lite, name: 'Test System', advancement, ...extra });
}

function sheet(schema, mutate) {
    let st = rpgSheetModule.empty();
    if (mutate) mutate(st);
    if (schema) st = rpgSheetModule.apply(st, { applySchema: schema }, user).state;
    return st;
}

const apply = (st, delta, ctx = user) => rpgSheetModule.apply(st, delta, ctx);

describe('classic profile through the reducer (unchanged behaviour)', () => {
    it('awards numeric XP, flags the level-up and levels exactly like before', () => {
        let st = rpgSheetModule.empty();
        let res = apply(st, { awardXp: 120 }, clerk);
        expect(res.applied).toContain('+120 XP');
        expect(res.notes).toContain('Level-up threshold reached!');
        st = res.state;
        expect(st.pc).toMatchObject({ xp: 120, xpToNext: 100, pendingLevelUp: true });
        res = apply(st, { levelUp: {} });
        st = res.state;
        expect(st.pc).toMatchObject({ level: 2, xp: 20, xpToNext: 150, pendingLevelUp: false });
        expect(st.advancementRules).toBeUndefined();
        expect(res.applied.some(a => /^Leveled up to Lv\.2 /.test(a))).toBe(true);
    });

    it('does not give party members XP and ignores combat victory', () => {
        let st = apply(rpgSheetModule.empty(), { partyAdd: [{ name: 'Lyra' }] }).state;
        expect(st.party.lyra.xp).toBeUndefined();
        st = apply(st, { awardXp: 50 }, clerk).state;
        expect(st.party.lyra.xp).toBeUndefined();
        st = apply(st, { combatWriteback: { outcome: 'victory', enemies: [{ tier: 'boss', defeated: true }], unitsFinal: [] } }).state;
        expect(st.pc.xp).toBe(50);
    });

    it('keeps the classic prompt line', () => {
        const st = rpgSheetModule.empty();
        const proj = rpgSheetModule.projectForPrompt(st, { schema: RULESET_PACKS.dnd_lite });
        expect(proj.fullText).toContain('Hero (Lv.1 ');
        expect(proj.fullText).not.toContain('XP');
    });
});

describe('XP levels with a profile', () => {
    const jrpg = schemaWith(getAdvancementPreset('classic_jrpg').advancement);
    const dnd = schemaWith(getAdvancementPreset('dnd_lite').advancement);

    it('auto level-up applies every crossed level at once', () => {
        let st = sheet(jrpg, s => { s.pc.classId = 'my_class'; });
        expect(st.advancementRules.levelUp).toBe('auto');
        const res = apply(st, { awardXp: 1000 }, clerk);
        st = res.state;
        expect(st.pc.level).toBeGreaterThan(3);
        expect(st.pc.pendingLevelUp).toBe(false);
        expect(st.pc.maxHp).toBeGreaterThan(25);
        expect(res.applied.filter(a => a.startsWith('Leveled up')).length).toBe(st.pc.level - 1);
    });

    it('confirm mode levels one at a time and re-flags while still above a threshold', () => {
        let st = sheet(dnd, s => { s.pc.classId = 'my_class'; });
        expect(st.pc.xpToNext).toBe(300);
        st = apply(st, { awardXp: { size: 'milestone', reason: 'Big deal' } }, clerk).state;
        expect(st.pc.xp).toBe(300);
        expect(st.pc.pendingLevelUp).toBe(true);
        st = apply(st, { awardXp: 700 }, clerk).state;
        st = apply(st, { levelUp: {} }).state;
        expect(st.pc.level).toBe(2);
        expect(st.pc.pendingLevelUp).toBe(true);
        st = apply(st, { levelUp: {} }).state;
        expect(st.pc.level).toBe(3);
        expect(st.pc.pendingLevelUp).toBe(false);
        expect(st.pc.xp).toBe(1000);
    });

    it('uses sizes relative to the level requirement and shows XP in the prompt', () => {
        let st = sheet(dnd);
        st = apply(st, { awardXp: { size: 'moderate' } }, clerk).state;
        expect(st.pc.xp).toBe(75);
        const proj = rpgSheetModule.projectForPrompt(st, { schema: dnd });
        expect(proj.fullText).toMatch(/Hero \(Level 1 · Local Heroes /);
        expect(proj.fullText).toContain('XP 75 (next at 300)');
    });

    it('awards combat victory XP by enemy tier and quest XP on completion', () => {
        let st = sheet(dnd);
        st = apply(st, { combatWriteback: { outcome: 'victory', enemies: [{ tier: 'elite', defeated: true }], unitsFinal: [] } }).state;
        expect(st.pc.xp).toBe(60);
        st = apply(st, { combatWriteback: { outcome: 'defeat', enemies: [{ tier: 'boss' }], unitsFinal: [] } }).state;
        expect(st.pc.xp).toBe(60);
        st = apply(st, { questsAdd: [{ title: 'Rats', xpReward: 'minor' }, { title: 'Dragon' }] }, clerk).state;
        expect(st.quests[0].xpReward).toBe('minor');
        st = apply(st, { questsUpdate: [{ title: 'Rats', status: 'completed' }] }, clerk).state;
        expect(st.pc.xp).toBe(90);
        st = apply(st, { questsUpdate: [{ title: 'Rats', status: 'completed' }] }, clerk).state;
        expect(st.pc.xp).toBe(90);
        st = apply(st, { questsUpdate: [{ title: 'Dragon', status: 'completed' }] }, clerk).state;
        expect(st.pc.xp).toBe(240);
    });

    it('respects source toggles and the level cap', () => {
        const noClerk = schemaWith({ xp: { sources: { clerk: false } }, levelCap: 2 });
        let st = sheet(noClerk);
        let res = apply(st, { awardXp: 'major' }, clerk);
        expect(res.state.pc.xp).toBe(0);
        expect(res.notes.join(' ')).toMatch(/off/);
        st = apply(st, { awardXp: 100 }).state;
        st = apply(st, { levelUp: {} }).state;
        expect(st.pc.level).toBe(2);
        res = apply(st, { awardXp: 500 });
        expect(res.state.pc.xp).toBe(0);
        expect(res.notes.join(' ')).toMatch(/level cap/);
        res = apply(st, { levelUp: {} });
        expect(res.state.pc.level).toBe(2);
    });

    it('bench missions award through the profile', () => {
        let st = sheet(dnd);
        st = apply(st, { partyAdd: [{ id: 'lyra', name: 'Lyra', level: 3 }] }).state;
        st = apply(st, { benchKey: 'lyra' }).state;
        st = apply(st, { dispatchBenchMission: { benchKey: 'lyra', difficulty: 10 } }).state;
        st = apply(st, { resolveBenchMissions: 5 }).state;
        expect(st.pc.xp).toBeGreaterThan(0);
    });
});

describe('party XP modes', () => {
    const mk = (partyXp) => schemaWith({ partyXp, curve: { type: 'geometric', base: 100, multiplier: 1.5 } });

    function withParty(schema) {
        let st = sheet(schema);
        st = apply(st, { partyAdd: [{ id: 'lyra', name: 'Lyra' }, { id: 'bram', name: 'Bram' }] }).state;
        return st;
    }

    it('shared gives everyone the full award and lets members level up', () => {
        let st = withParty(mk('shared'));
        expect(st.party.lyra).toMatchObject({ xp: 0, xpToNext: 100, pendingLevelUp: false });
        st = apply(st, { awardXp: 120 }, clerk).state;
        expect([st.pc.xp, st.party.lyra.xp, st.party.bram.xp]).toEqual([120, 120, 120]);
        expect(st.party.lyra.pendingLevelUp).toBe(true);
        st = apply(st, { levelUp: { unit: 'lyra' } }).state;
        expect(st.party.lyra).toMatchObject({ level: 2, xp: 20, xpToNext: 150, pendingLevelUp: false });
        expect(st.pc.level).toBe(1);
    });

    it('split divides the award', () => {
        let st = withParty(mk('split'));
        st = apply(st, { awardXp: 90 }, clerk).state;
        expect([st.pc.xp, st.party.lyra.xp, st.party.bram.xp]).toEqual([30, 30, 30]);
    });

    it('pc_only syncs party levels to the PC', () => {
        let st = withParty(mk('pc_only'));
        st.pc.classId = 'my_class';
        st = apply(st, { awardXp: 100 }, clerk).state;
        expect(st.party.lyra.xp).toBeUndefined();
        st = apply(st, { levelUp: {} }).state;
        expect(st.party.lyra.level).toBe(2);
    });

    it('off leaves party levels alone', () => {
        let st = withParty(mk('off'));
        st.pc.classId = 'my_class';
        st = apply(st, { awardXp: 100 }, clerk).state;
        st = apply(st, { levelUp: {} }).state;
        expect(st.party.lyra.level).toBe(1);
        expect(st.party.lyra.xp).toBeUndefined();
    });

    it('a party award can target one member', () => {
        let st = withParty(mk('shared'));
        st = apply(st, { awardXp: { amount: 40, unit: 'bram' } }, clerk).state;
        expect([st.pc.xp, st.party.lyra.xp, st.party.bram.xp]).toEqual([0, 0, 40]);
    });
});

describe('milestone mode', () => {
    const ms = schemaWith(getAdvancementPreset('narrative_lite').advancement);

    it('ignores XP and lets the Clerk propose a level-up the player confirms', () => {
        let st = sheet(ms, s => { s.pc.classId = 'my_class'; });
        let res = apply(st, { awardXp: 200 }, clerk);
        expect(res.state.pc.xp).toBe(0);
        expect(res.notes.join(' ')).toMatch(/milestone/);
        st = apply(st, { proposeLevelUp: { reason: 'Defeated the lich' } }, clerk).state;
        expect(st.pc.pendingLevelUp).toBe(true);
        expect(st.pc.level).toBe(1);
        st = apply(st, { levelUp: {} }).state;
        expect(st.pc.level).toBe(2);
        expect(st.pc.pendingLevelUp).toBe(false);
        expect(st.pc.maxHp).toBe(25 + 4);
    });

    it('ignores proposals outside milestone systems', () => {
        const st = sheet(schemaWith({}));
        const res = apply(st, { proposeLevelUp: { reason: 'x' } }, clerk);
        expect(res.state.pc.pendingLevelUp).toBe(false);
    });
});

describe('skill-based mode', () => {
    const preset = getAdvancementPreset('scifi_cyberpunk');
    const sci = normalizeCustomRuleset({
        ...RULESET_PACKS.scifi_cyberpunk,
        name: 'Sci Test',
        advancement: preset.advancement,
        progression: { enabled: true, respec: true, pools: preset.progressionPools },
    });

    function sciSheet() {
        return sheet(sci, s => {
            s.pc.level = 4;
            s.pc.xp = 30;
            s.pc.skills = [{ name: 'Hacking', statId: 'TECH', bonus: 2 }, { name: 'Stealth', statId: 'REF', bonus: 1 }];
        });
    }

    it('turns XP into a currency and hides the level', () => {
        let st = sciSheet();
        expect(st.pc.xp).toBe(0);
        expect(st.pc.levelXpStash.xp).toBe(30);
        expect(st.pc.level).toBe(1);
        st = apply(st, { awardXp: { size: 'major' } }, clerk).state;
        expect(st.pc.xp).toBe(5);
        expect(st.pc.xpEarned).toBe(5);
        expect(st.pc.pendingLevelUp).toBe(false);
        const proj = rpgSheetModule.projectForPrompt(st, { schema: sci });
        expect(proj.fullText).toMatch(/Hero \((?!Lv)/);
        expect(proj.fullText).toContain('IP 5');
        const res = apply(st, { levelUp: {} });
        expect(res.state.pc.level).toBe(1);
        // Switching back to a level system restores the level and its XP.
        const back = apply(st, { applySchema: RULESET_PACKS.dnd_lite }).state;
        expect(back.pc).toMatchObject({ level: 4, xp: 30, xpToNext: 338 });
        expect(back.pc.levelXpStash).toBeUndefined();
        expect(back.pc.currencyStash).toBe(5);
        const again = apply(back, { applySchema: sci }).state;
        expect(again.pc.xp).toBe(5);
    });

    it('spends the balance on currency pools and refunds on respec', () => {
        let st = sciSheet();
        st = apply(st, { awardXp: 10 }, clerk).state;
        let res = apply(st, { spendPoints: { pool: 'skill', changes: { Hacking: 2 } } });
        st = res.state;
        expect(st.pc.skills[0].bonus).toBe(4);
        expect(st.pc.xp).toBe(10 - (1 + 2));
        res = apply(st, { spendPoints: { pool: 'attr', changes: { TECH: 2 } } });
        expect(res.notes.join(' ')).toMatch(/Not enough IP/);
        expect(res.state.pc.attributes.TECH).toBe(5);
        st = apply(st, { respec: { unit: 'pc' } }).state;
        expect(st.pc.xp).toBe(10);
        expect(st.pc.skills[0].bonus).toBe(2);
    });

    it('raises the effective level from total ranks', () => {
        let st = sciSheet();
        st = apply(st, { awardXp: 100 }, clerk).state;
        st = apply(st, { spendPoints: { pool: 'skill', changes: { Hacking: 4 } } }).state;
        expect(st.pc.level).toBe(2);
    });

    it('improves skills by use (Clerk ticks, confirm resolution, rank cap)', () => {
        let st = sciSheet();
        let res = apply(st, { skillProgress: [{ skill: 'Hacking', amount: 'major', reason: 'Cracked the vault' }] }, clerk);
        st = res.state;
        expect(st.pc.skillGrowth.skills.hacking.progress).toBe(25);
        // Narrative ticks are capped at a major tick.
        st = apply(st, { skillProgress: [{ skill: 'Hacking', amount: 400 }] }, clerk).state;
        expect(st.pc.skillGrowth.skills.hacking.progress).toBe(50);
        st = apply(st, { skillProgress: [{ skill: 'Hacking', amount: 'major' }, { skill: 'Hacking', amount: 'major' }] }, clerk).state;
        expect(st.pc.skillGrowth.skills.hacking).toMatchObject({ progress: 100, ready: true });
        res = apply(st, { improveSkill: { skill: 'Hacking' } }, clerk);
        expect(res.state.pc.skills[0].bonus).toBe(2);
        st = apply(st, { improveSkill: { skill: 'Hacking' } }).state;
        expect(st.pc.skills[0].bonus).toBe(3);
        expect(st.pc.skillGrowth.skills.hacking).toMatchObject({ progress: 0, ready: false, ranks: 1 });
        res = apply(st, { skillProgress: [{ skill: 'Piloting', amount: 'minor' }] }, clerk);
        expect(res.notes.join(' ')).toMatch(/no skill/);
    });

    it('combat skill use ticks small amounts with a per-encounter cap', () => {
        let st = sciSheet();
        st = apply(st, { combatWriteback: { outcome: 'victory', enemies: [], unitsFinal: [], skillUses: { pc: { Hacking: 2, Stealth: 10 } } } }).state;
        expect(st.pc.skillGrowth.skills.hacking.progress).toBe(6);
        expect(st.pc.skillGrowth.skills.stealth.progress).toBe(9);
    });

    it('protects grown ranks from AI skill rewrites', () => {
        let st = sciSheet();
        st.pc.skillGrowth = { skills: { hacking: { progress: 0, ready: false, ranks: 2 } }, seq: 1, recent: [] };
        st = apply(st, { pc: { skills: [{ name: 'Stealth', bonus: 1 }] } }, clerk).state;
        expect(st.pc.skills.map(s => s.name)).toEqual(['Stealth', 'Hacking']);
    });
});

describe('improve-by-use details', () => {
    function growthSheet(skillGrowth) {
        return sheet(schemaWith({ skillGrowth: { byUse: true, ...skillGrowth } }), s => {
            s.pc.skills = [{ name: 'Athletics', bonus: 4 }];
        });
    }

    it('auto resolution improves at once; speed scales ticks', () => {
        let st = growthSheet({ resolution: 'auto', speed: 4 });
        st = apply(st, { skillProgress: { skill: 'athletics', amount: 'major' } }, clerk).state;
        expect(st.pc.skills[0].bonus).toBe(5);
        expect(st.pc.skillGrowth.skills.athletics.progress).toBe(0);
        let slow = growthSheet({ speed: 0.25 });
        slow = apply(slow, { skillProgress: { skill: 'Athletics', amount: 'minor' } }, clerk).state;
        expect(slow.pc.skillGrowth.skills.athletics.progress).toBe(1);
    });

    it('roll resolution needs a d100 over the current value (rolled user-side)', () => {
        let st = growthSheet({ resolution: 'roll', rollScale: 10 });
        for (let i = 0; i < 4; i++) st = apply(st, { skillProgress: { skill: 'Athletics', amount: 'major' } }, clerk).state;
        expect(st.pc.skillGrowth.skills.athletics.ready).toBe(true);
        let res = apply(st, { improveSkill: { skill: 'Athletics' } });
        expect(res.notes.join(' ')).toMatch(/d100/);
        res = apply(st, { improveSkill: { skill: 'Athletics', roll: 30 } });
        expect(res.state.pc.skills[0].bonus).toBe(4);
        expect(res.state.pc.skillGrowth.skills.athletics.ready).toBe(false);
        res = apply(st, { improveSkill: { skill: 'Athletics', roll: 41 } });
        expect(res.state.pc.skills[0].bonus).toBe(5);
    });

    it('stops at the rank cap', () => {
        let st = growthSheet({ resolution: 'auto', maxRank: '1' });
        for (let i = 0; i < 8; i++) st = apply(st, { skillProgress: { skill: 'Athletics', amount: 'major' } }, clerk).state;
        expect(st.pc.skills[0].bonus).toBe(5);
        const res = apply(st, { skillProgress: { skill: 'Athletics', amount: 'major' } }, clerk);
        expect(res.notes.join(' ')).toMatch(/rank cap/);
    });

    it('is ignored when growth is off', () => {
        const st = sheet(schemaWith({}));
        const res = apply(st, { skillProgress: { skill: 'Athletics', amount: 'major' } }, clerk);
        expect(res.state.pc.skillGrowth).toBeUndefined();
    });
});

describe('migration via applySchema', () => {
    it('recomputes thresholds, never lowers the level and resolves rules from the snapshot', () => {
        let st = rpgSheetModule.empty();
        st.pc.level = 5;
        st.pc.xp = 100;
        st.pc.xpToNext = 507;
        const dnd = schemaWith(getAdvancementPreset('dnd_lite').advancement);
        st = apply(st, { applySchema: dnd }).state;
        expect(st.pc).toMatchObject({ level: 5, xp: 6600, xpToNext: 14000 });
        expect(resolveAdvancementRules(st).curve.type).toBe('table');
        st = apply(st, { applySchema: RULESET_PACKS.dnd_lite }).state;
        expect(st.advancementRules).toBeUndefined();
        expect(st.pc).toMatchObject({ level: 5, xp: 100 });
    });

    it('re-applying the same schema does not touch XP', () => {
        const dnd = schemaWith(getAdvancementPreset('dnd_lite').advancement);
        let st = sheet(dnd);
        st = apply(st, { awardXp: 50 }, clerk).state;
        st = apply(st, { applySchema: dnd }).state;
        expect(st.pc.xp).toBe(50);
    });
});

describe('class mastery is unchanged by the shared tick helper', () => {
    it('keeps the class mastery numbers', () => {
        expect(resolveTickAmount('minor')).toBe(5);
        expect(resolveTickAmount('moderate')).toBe(12);
        expect(resolveTickAmount('major', MASTERY_TICK_SIZES)).toBe(25);
        expect(resolveTickAmount('bogus')).toBe(0);
        expect(scaleTick(5, 0.1)).toBe(1);
        expect(scaleTick(12, 1.5)).toBe(18);
        expect(scaleTick(-3, 2)).toBe(-3);
        expect(encounterUseTicks(5)).toBe(9);

        let cs = createEmptyClassState('Ranger');
        let res = applyMasteryTick(cs, 'moderate', { masterySpeed: 1.5, reason: 'Tracked the beast' });
        expect(res.state.mastery).toBe(18);
        expect(res.toasts[0].text).toBe('Ranger Mastery +18 (18/100) — Tracked the beast');
        expect(res.state.recentEvents.at(-1)).toMatchObject({ type: 'mastery_tick', delta: 18 });
        res = applyMasteryTick(res.state, 200, { narrativeCap: true });
        expect(res.state.mastery).toBe(43);
        const combat = applyCombatMasteryTick(res.state, { enemies: [{ tier: 'boss' }], outcome: 'victory', skillUses: 4 });
        expect(combat.state.mastery).toBe(43 + 18 + 9);
    });

    it('still ticks class mastery on a level-up delta', () => {
        let root = classSystemModule.empty();
        root = classSystemModule.apply(root, { transition: { toClassName: 'Ranger', reason: 'Start' } }, {}).state;
        const before = root.state.mastery || 0;
        root = classSystemModule.apply(root, { levelUpTick: true }, {}).state;
        if (root.state.activeClassId) expect(root.state.mastery).toBe(before + 15);
    });
});

describe('combat engine records skill uses for growth', () => {
    it('counts ally skill uses per unit in the encounter outcome', async () => {
        const { createEncounter, executeAction, finalizeEncounter } = await import('../src/core/combat/combat-engine.js');
        const board = createEncounter({
            mode: 'tactical',
            gridSize: 10,
            seed: 'growth_seed',
            units: [
                { id: 'pc', name: 'Hero', side: 'ally', x: 2, y: 5, hp: 30, maxHp: 30, ac: 14, damage: '1d8+4', range: 1, skillIds: ['frost_cone'] },
                { id: 'e1', name: 'Goblin', side: 'enemy', x: 3, y: 5, hp: 20, maxHp: 20, ac: 12, saves: { fort: 1, ref: 1, will: 0 } },
            ],
        });
        const after = executeAction(board, { actorId: 'pc', type: 'skill', skillId: 'frost_cone', targetCell: { x: 4, y: 5 } });
        const outcome = finalizeEncounter(after.board, 'victory');
        const name = after.board.skills.frost_cone.name;
        expect(outcome.skillUses.pc[name]).toBe(1);
    });
});
