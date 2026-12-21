import { describe, it, expect } from 'vitest';
import {
    createEncounter,
    executeAction,
    endTurn,
    endPlayerPhase,
    getPendingAiUnitIds,
    runPendingAiTurns,
    chooseLocalAiAction,
    finalizeEncounter,
} from '../src/core/combat/combat-engine.js';
import { validateCompiledFormCard } from '../src/core/class-system/races.js';
import { buildCombatUnitFromSheet, collectSubjectForms } from '../src/core/combat/unit-builder.js';
import { STARTER_SKILLS, normalizeFormDuration } from '../src/core/rulesets/skill-registry.js';
import { skillsModule } from '../src/modules/skills-module.js';

const hero = (extra = {}) => ({ id: 'pc', name: 'Hero', side: 'ally', hp: 30, maxHp: 30, ac: 14, atkBonus: 5, damage: '1d8+3', move: 5, x: 1, y: 1, ...extra });
const orc = (extra = {}) => ({ id: 'orc', name: 'Orc', side: 'enemy', hp: 40, maxHp: 40, ac: 8, atkBonus: 3, damage: '1d6', move: 5, x: 8, y: 1, ...extra });

function phased(units, opts = {}) {
    return createEncounter({ seed: 'turns', units, skills: STARTER_SKILLS, ...opts });
}

describe('turn budget (phased)', () => {
    it('allows one move budget, one action and one bonus action per turn', () => {
        let b = phased([hero({ skillIds: ['power_strike'] }), orc({ x: 4, y: 1 })]);
        let r = executeAction(b, { actorId: 'pc', type: 'move', targetCell: { x: 3, y: 1 } });
        expect(r.ok).toBe(true);
        expect(r.board.units[0].budget.move).toBe(3);
        r = executeAction(r.board, { actorId: 'pc', type: 'move', targetCell: { x: 3, y: 6 } });
        expect(r.ok).toBe(false);
        r = executeAction(r.board, { actorId: 'pc', type: 'attack', targetId: 'orc' });
        expect(r.ok).toBe(true);
        const again = executeAction(r.board, { actorId: 'pc', type: 'attack', targetId: 'orc' });
        expect(again.ok).toBe(false);
        expect(again.reason).toMatch(/already used their action/);
        const skill = executeAction(r.board, { actorId: 'pc', type: 'skill', skillId: 'power_strike', targetId: 'orc' });
        expect(skill.ok).toBe(false);
    });

    it('Dash spends the action to add a second move budget', () => {
        const b = phased([hero(), orc()]);
        const r = executeAction(b, { actorId: 'pc', type: 'dash' });
        expect(r.ok).toBe(true);
        expect(r.board.units[0].budget).toMatchObject({ move: 10, action: false });
    });

    it('enemies cannot act during the player phase; ending it runs the enemy phase and a new round', async () => {
        const b = phased([hero(), orc({ x: 6, y: 1 })]);
        expect(executeAction(b, { actorId: 'orc', type: 'defend' }).ok).toBe(false);
        let next = endPlayerPhase(b).board;
        expect(next.activeSide).toBe('enemy');
        expect(getPendingAiUnitIds(next)).toEqual(['orc']);
        next = await runPendingAiTurns(next);
        expect(next.round).toBe(2);
        expect(next.activeSide).toBe('ally');
        const orcNow = next.units.find(u => u.id === 'orc');
        // Moved its full speed toward the hero and attacked.
        expect(Math.max(Math.abs(orcNow.x - 1), Math.abs(orcNow.y - 1))).toBe(1);
        expect(next.log.some(l => /Orc strike #1/.test(l))).toBe(true);
    });

    it('a stunned unit loses its turn', () => {
        let b = phased([hero({ statuses: [{ name: 'Stun', behavior: 'stunned', rounds: 3 }] }), orc()]);
        b = endPlayerPhase(b).board;
        b = endPlayerPhase(endTurn(b, 'orc').board).board;
        expect(b.round).toBe(2);
        expect(b.units[0].turnDone).toBe(true);
        expect(b.log.some(l => /stunned and loses their turn/.test(l))).toBe(true);
    });

    it('Flee removes the unit; if the whole party flees the fight ends in a retreat', () => {
        const r = executeAction(phased([hero(), orc()]), { actorId: 'pc', type: 'flee' });
        expect(r.ok).toBe(true);
        expect(r.board.finished).toBe(true);
        expect(r.board.outcome).toBe('fled');
    });
});

describe('initiative order', () => {
    it('only the active unit may act, and End Turn hands play to the next unit', async () => {
        let b = createEncounter({ seed: 'init-order', turnStyle: 'initiative', units: [hero({ init: 30 }), orc({ init: -30 })] });
        expect(b.activeUnitId).toBe('pc');
        expect(executeAction(b, { actorId: 'orc', type: 'defend' }).reason).toMatch(/not Orc's turn/);
        b = endTurn(b, 'pc').board;
        expect(b.activeUnitId).toBe('orc');
        expect(getPendingAiUnitIds(b)).toEqual(['orc']);
        b = await runPendingAiTurns(b);
        expect(b.activeUnitId).toBe('pc');
        expect(b.round).toBe(2);
    });
});

describe('skill rules', () => {
    it('checks range and rolls to hit for damage skills without a save', () => {
        let b = phased([hero({ skillIds: ['power_strike'] }), orc({ x: 6, y: 1 })]);
        const far = executeAction(b, { actorId: 'pc', type: 'skill', skillId: 'power_strike', targetId: 'orc' });
        expect(far.ok).toBe(false);
        expect(far.reason).toMatch(/Out of range/);
        b = phased([hero({ skillIds: ['power_strike'] }), orc({ x: 2, y: 1 })]);
        const near = executeAction(b, { actorId: 'pc', type: 'skill', skillId: 'power_strike', targetId: 'orc' });
        expect(near.ok).toBe(true);
        expect(near.board.log.some(l => /Power Strike \(\d+\+\d+=\d+ vs AC \d+\)/.test(l))).toBe(true);
    });

    it('never heals an enemy, and a heal with no target lands on the caster', () => {
        const b = phased([hero({ hp: 5, skillIds: ['mend_wounds'] }), orc({ x: 2, y: 1 })]);
        const bad = executeAction(b, { actorId: 'pc', type: 'skill', skillId: 'mend_wounds', targetId: 'orc' });
        expect(bad.ok).toBe(false);
        expect(bad.reason).toMatch(/targets allies/);
        const self = executeAction(b, { actorId: 'pc', type: 'skill', skillId: 'mend_wounds' });
        expect(self.ok).toBe(true);
        expect(self.board.units[0].hp).toBeGreaterThan(5);
    });

    it('bonus-action skills leave the main action free', () => {
        const sheet = { name: 'Hero', hp: 5, maxHp: 30, abilities: [{ name: 'Second Wind', category: 'Active', uses: 1, maxUses: 1, effect: 'Bonus Action (1/encounter): Recover 1d8 + level HP.' }] };
        const built = buildCombatUnitFromSheet(sheet, { id: 'pc', registry: STARTER_SKILLS });
        const b = phased([{ ...built.unit, x: 1, y: 1 }, orc({ x: 2, y: 1 })], { skills: { ...STARTER_SKILLS, ...built.skills } });
        let r = executeAction(b, { actorId: 'pc', type: 'skill', skillId: 'second_wind', targetId: 'pc' });
        expect(r.ok).toBe(true);
        expect(r.board.units[0].budget).toMatchObject({ action: true, bonus: false });
        r = executeAction(r.board, { actorId: 'pc', type: 'attack', targetId: 'orc' });
        expect(r.ok).toBe(true);
    });

    it('area attacks spare allies unless the area allows friendly fire', () => {
        const b = phased([
            hero({ skillIds: ['fireball'], spellSlots: { 3: { cur: 1, max: 1 } } }),
            { id: 'ally', name: 'Bram', side: 'ally', x: 5, y: 5, hp: 20, maxHp: 20 },
            orc({ x: 5, y: 4 }),
        ]);
        const r = executeAction(b, { actorId: 'pc', type: 'skill', skillId: 'fireball', targetCell: { x: 5, y: 5 } });
        expect(r.ok).toBe(true);
        expect(r.board.units.find(u => u.id === 'ally').hp).toBe(20);
    });

    it('the local AI uses a healing skill on a badly hurt ally', () => {
        const b = createEncounter({
            seed: 'ai-heal',
            turnStyle: 'initiative',
            skills: STARTER_SKILLS,
            units: [
                hero({ init: -30, x: 0, y: 0 }),
                orc({ id: 'shaman', name: 'Shaman', init: 30, x: 8, y: 8, skillIds: ['mend_wounds'] }),
                orc({ id: 'brute', name: 'Brute', init: 0, x: 8, y: 7, hp: 5 }),
            ],
        });
        const act = chooseLocalAiAction(b, 'shaman');
        expect(act).toMatchObject({ type: 'skill', skillId: 'mend_wounds', targetId: 'brute' });
    });
});

describe('transformations', () => {
    const regForms = {
        wolf: { id: 'wolf', name: 'Wolf', replaceSkills: true, compiled: true, source: 'compiler', ac: 15, attackBonus: 7, damage: '2d6+3', speed: 8,
            skills: [{ name: 'Savage Bite', category: 'Active', effect: 'Melee: 2d8+2 damage.' }] },
        storm: { id: 'storm', name: 'Storm Aspect', replaceSkills: false, compiled: true, source: 'compiler',
            skills: [{ name: 'Static Lash', category: 'Active', effect: 'Range 30 ft: 1d10 lightning damage.' }] },
    };
    const subject = { raceRoster: { transformations: [{ formId: 'wolf', name: 'Wolf' }, { formId: 'storm', name: 'Storm Aspect' }, { formId: 'lich', name: 'Lich', status: 'lost' }] } };

    it('collects every unlocked form with its own skills, and stats only for compiled full shifts', () => {
        const forms = collectSubjectForms(subject, regForms);
        expect(forms.map(f => f.id)).toEqual(['wolf', 'storm']);
        expect(forms[0].stats).toMatchObject({ ac: 15, attackBonus: 7, speed: 8 });
        expect(forms[1].stats).toBeUndefined();
    });

    it('swaps skill sets in combat: full shift replaces, aspect adds, revert restores', () => {
        const sheet = { name: 'Kael', hp: 30, maxHp: 30, ac: 12, atkBonus: 4, abilities: [{ name: 'Herbal Poultice', category: 'Active', effect: 'Touch: restore 1d6 HP.' }] };
        const built = buildCombatUnitFromSheet(sheet, { id: 'pc', registry: STARTER_SKILLS, forms: collectSubjectForms(subject, regForms) });
        expect(Object.keys(built.unit.formLoadouts)).toEqual(['wolf', 'storm']);
        let b = phased([{ ...built.unit, x: 1, y: 1 }, orc()], { skills: { ...STARTER_SKILLS, ...built.skills } });
        expect(b.units[0].skillIds).toEqual(['herbal_poultice']);

        let r = executeAction(b, { actorId: 'pc', type: 'transform', formId: 'wolf' });
        expect(r.ok).toBe(true);
        let pc = r.board.units[0];
        expect(pc.skillIds).toEqual(['savage_bite']);
        expect(pc).toMatchObject({ ac: 15, atkBonus: 7, damage: '2d6+3', activeFormId: 'wolf' });
        expect(r.board.skills.savage_bite.damage).toBe('2d8+2');

        b = endPlayerPhase(r.board).board;
        b = endTurn(b, 'orc').board;
        r = executeAction(b, { actorId: 'pc', type: 'transform', formId: 'storm' });
        pc = r.board.units[0];
        expect(pc.skillIds).toEqual(['herbal_poultice', 'static_lash']);
        expect(pc.ac).toBe(12);

        b = endPlayerPhase(r.board).board;
        b = endTurn(b, 'orc').board;
        r = executeAction(b, { actorId: 'pc', type: 'revert_form' });
        expect(r.board.units[0].skillIds).toEqual(['herbal_poultice']);
        expect(r.board.units[0].activeFormId).toBe(null);
    });

    it('starts the fight already transformed when the character is in a form', () => {
        const built = buildCombatUnitFromSheet({ name: 'Kael' }, { id: 'pc', registry: STARTER_SKILLS, forms: collectSubjectForms(subject, regForms), activeFormId: 'wolf' });
        const b = phased([built.unit, orc()], { skills: { ...STARTER_SKILLS, ...built.skills } });
        expect(b.units[0].skillIds).toEqual(['savage_bite']);
    });

    it('registers form skills in the Skill Registry when a form is saved', () => {
        const reg = skillsModule.apply(skillsModule.empty(), { upsertForm: regForms.wolf }).state;
        expect(reg.forms.wolf).toBeTruthy();
        expect(reg.skills.savage_bite.owners).toEqual([expect.objectContaining({ type: 'form', name: 'Wolf' })]);
    });
});

describe('transformation durations', () => {
    const forms = [
        { id: 'wolf', name: 'Wolf', replaceSkills: false, duration: { mode: 'toggle' }, skills: [{ name: 'Savage Bite', effect: 'Melee: 2d8 damage.' }] },
        { id: 'rage', name: 'Battle Rage', replaceSkills: false, duration: { mode: 'combat' }, skills: [{ name: 'Reckless Swing', effect: 'Melee: 2d10 damage.' }] },
        { id: 'potion', name: 'Giant Form', replaceSkills: false, duration: { mode: 'rounds', rounds: 2 }, skills: [{ name: 'Stomp', effect: 'Melee: 3d6 damage.' }] },
    ];
    const start = (activeFormId = null) => {
        const built = buildCombatUnitFromSheet({ name: 'Kael' }, { id: 'pc', registry: STARTER_SKILLS, forms, activeFormId });
        return phased([{ ...built.unit, x: 1, y: 1 }, orc()], { skills: { ...STARTER_SKILLS, ...built.skills } });
    };
    const nextRound = (b) => endTurn(endPlayerPhase(b).board, 'orc').board;

    it('timed forms wear off after their rounds', () => {
        let b = executeAction(start(), { actorId: 'pc', type: 'transform', formId: 'potion' }).board;
        expect(b.units[0].formRoundsLeft).toBe(2);
        b = nextRound(b);
        expect(b.units[0].activeFormId).toBe('potion');
        b = nextRound(b);
        expect(b.units[0].activeFormId).toBe(null);
        expect(b.log.some(l => /Giant Form wore off/.test(l))).toBe(true);
    });

    it('only at-will forms carry over after combat', () => {
        let b = executeAction(start(), { actorId: 'pc', type: 'transform', formId: 'rage' }).board;
        let out = finalizeEncounter(b, 'victory').unitsFinal[0];
        expect(out).toMatchObject({ activeFormId: 'rage', persistentFormId: null, startFormId: null });

        b = executeAction(start(), { actorId: 'pc', type: 'transform', formId: 'wolf' }).board;
        out = finalizeEncounter(b, 'victory').unitsFinal[0];
        expect(out).toMatchObject({ persistentFormId: 'wolf', persistentFormName: 'Wolf' });

        b = executeAction(start('wolf'), { actorId: 'pc', type: 'revert_form' }).board;
        out = finalizeEncounter(b, 'victory').unitsFinal[0];
        expect(out).toMatchObject({ startFormId: 'wolf', persistentFormId: null });
    });

    it('a timed form entered from an at-will form falls back to it when it wears off', () => {
        let b = executeAction(start('wolf'), { actorId: 'pc', type: 'transform', formId: 'potion' }).board;
        b = nextRound(nextRound(b));
        expect(b.units[0].activeFormId).toBe('wolf');
    });

    it('form durations are normalized, old forms default to at will, and compiled cards keep the mode', () => {
        expect(normalizeFormDuration(undefined)).toMatchObject({ mode: 'toggle' });
        expect(normalizeFormDuration({ rounds: 3, permanent: false })).toMatchObject({ mode: 'toggle' });
        expect(normalizeFormDuration({ mode: 'rounds', rounds: 4 })).toMatchObject({ mode: 'rounds', rounds: 4 });
        const v = validateCompiledFormCard({ name: 'Rage', brief: 'Fury.', duration: 'lasts for the battle', skills: [{ name: 'Roar' }] });
        expect(v.form.duration.mode).toBe('combat');
        const t = validateCompiledFormCard({ name: 'Elixir', brief: 'x', duration: { mode: 'rounds', rounds: 5 }, skills: [{ name: 'Grow' }] });
        expect(t.form.duration).toMatchObject({ mode: 'rounds', rounds: 5 });
    });
});
