import { describe, it, expect } from 'vitest';
import {
    createEncounter,
    executeAction,
    endTurn,
    endPlayerPhase,
    finishDeployment,
    chooseLocalAiAction,
    finalizeEncounter,
    previewAction,
} from '../src/core/combat/combat-engine.js';
import {
    getAttackMode,
    hitChancePct,
    rollD20,
    applyDamageTraits,
    inferDamageType,
    getPacingRules,
    rowBlockReason,
} from '../src/core/combat/rules.js';
import { buildEnemyRoster, buildEnemyStatBlock } from '../src/core/combat/roster.js';
import { listLegalActions } from '../src/core/combat/ai-options.js';
import { buildCombatUnitFromSheet } from '../src/core/combat/unit-builder.js';
import { STARTER_SKILLS } from '../src/core/rulesets/skill-registry.js';
import { createSeededRng } from '../src/core/dice/dice.js';

const hero = (extra = {}) => ({ id: 'pc', name: 'Hero', side: 'ally', hp: 30, maxHp: 30, ac: 14, atkBonus: 5, damage: '1d8+3', move: 5, x: 1, y: 1, ...extra });
const mira = (extra = {}) => ({ id: 'mira', name: 'Mira', side: 'ally', hp: 20, maxHp: 20, ac: 12, atkBonus: 3, damage: '1d6', move: 5, x: 1, y: 2, ...extra });
const orc = (extra = {}) => ({ id: 'orc', name: 'Orc', side: 'enemy', hp: 40, maxHp: 40, ac: 8, atkBonus: 3, damage: '1d6', move: 5, x: 2, y: 1, ...extra });

const sandbox = (units, opts = {}) => createEncounter({ seed: 'rules', units, skills: STARTER_SKILLS, enforceTurns: false, ...opts });
const unit = (b, id) => b.units.find(u => u.id === id);

describe('advantage and disadvantage', () => {
    it('gives disadvantage against a defending target and for ranged attacks in melee', () => {
        const b = sandbox([hero({ range: 6 }), orc({ statuses: ['defending'] })]);
        const m = getAttackMode(b, unit(b, 'pc'), unit(b, 'orc'), { ranged: true });
        expect(m.mode).toBe('dis');
        expect(m.dis.join(' ')).toMatch(/defending/);
        expect(m.dis.join(' ')).toMatch(/ranged attack in melee/);
    });

    it('gives advantage against a stunned target and cancels with disadvantage', () => {
        const b = sandbox([hero(), orc({ statuses: ['Stunned'] })]);
        expect(getAttackMode(b, unit(b, 'pc'), unit(b, 'orc')).mode).toBe('adv');
        const b2 = sandbox([hero({ statuses: ['Poisoned'] }), orc({ statuses: ['Stunned'] })]);
        expect(getAttackMode(b2, unit(b2, 'pc'), unit(b2, 'orc')).mode).toBe('normal');
    });

    it('rolls two dice and shows it in the hit chance', () => {
        const rng = createSeededRng('adv');
        const r = rollD20(rng, 'adv');
        expect(r.rolls).toHaveLength(2);
        expect(r.d20).toBe(Math.max(...r.rolls));
        expect(hitChancePct(11, 'normal')).toBe(50);
        expect(hitChancePct(11, 'adv')).toBe(75);
        expect(hitChancePct(11, 'dis')).toBe(25);
        const b = sandbox([hero(), orc({ ac: 16, statuses: ['defending'] })]);
        const pv = previewAction(b, 'pc', { type: 'attack', targetId: 'orc' });
        expect(pv.rollMode).toBe('dis');
        expect(pv.modeNote).toMatch(/disadvantage/);
    });
});

describe('damage types', () => {
    it('applies immunity, resistance and vulnerability', () => {
        const u = { immunities: ['poison'], resistances: ['physical'], vulnerabilities: ['fire'] };
        expect(applyDamageTraits(u, 10, 'poison')).toEqual({ dmg: 0, tag: 'immune' });
        expect(applyDamageTraits(u, 10, 'slashing')).toEqual({ dmg: 5, tag: 'resisted' });
        expect(applyDamageTraits(u, 10, 'fire')).toEqual({ dmg: 20, tag: 'vulnerable' });
        expect(applyDamageTraits(u, 10, 'cold')).toEqual({ dmg: 10, tag: '' });
    });

    it('infers a type from skill text without false matches', () => {
        expect(inferDamageType('Fire Bolt')).toBe('fire');
        expect(inferDamageType('Lightning Bolt')).toBe('lightning');
        expect(inferDamageType('Shield of Protection')).toBe('');
        expect(inferDamageType('Frost Cone: 3d6 cold damage')).toBe('cold');
    });

    it('an enemy immune to cold takes nothing from Frost Cone', () => {
        const b = sandbox([hero({ skillIds: ['frost_cone'] }), orc({ immunities: ['cold'] })]);
        const r = executeAction(b, { actorId: 'pc', type: 'skill', skillId: 'frost_cone', targetCell: { x: 3, y: 1 } });
        expect(r.ok).toBe(true);
        expect(unit(r.board, 'orc').hp).toBe(40);
        expect(r.board.log.join('\n')).toMatch(/immune to cold/);
    });
});

describe('downed allies and death saves', () => {
    it('drops an ally at 0 HP instead of killing them, and a heal brings them back', () => {
        let b = sandbox([hero({ skillIds: ['mend_wounds'] }), mira({ hp: 1 }), orc({ damage: '1d1+5', atkBonus: 30, x: 2, y: 2 })]);
        let r = executeAction(b, { actorId: 'orc', type: 'attack', targetId: 'mira' });
        const m = unit(r.board, 'mira');
        expect(m.downed).toBe(true);
        expect(m.defeated).toBe(true);
        expect(m.dead).toBe(false);
        expect(r.board.finished).toBe(false);
        r = executeAction(r.board, { actorId: 'pc', type: 'skill', skillId: 'mend_wounds', targetId: 'mira' });
        expect(r.ok).toBe(true);
        const back = unit(r.board, 'mira');
        expect(back.downed).toBe(false);
        expect(back.defeated).toBe(false);
        expect(back.hp).toBeGreaterThan(0);
    });

    it('kills outright on massive overkill, except in Forgiving pacing', () => {
        const units = [hero(), mira({ hp: 5 }), orc({ damage: '1d1+40', atkBonus: 30, x: 2, y: 2 })];
        const r = executeAction(sandbox(units), { actorId: 'orc', type: 'attack', targetId: 'mira' });
        expect(unit(r.board, 'mira').dead).toBe(true);
        const r2 = executeAction(sandbox(units, { pacing: 'forgiving' }), { actorId: 'orc', type: 'attack', targetId: 'mira' });
        expect(unit(r2.board, 'mira').downed).toBe(true);
    });

    it('rolls death saves each round until stable or dead', () => {
        let b = createEncounter({ seed: 'ds', units: [hero(), mira({ hp: 0 }), orc({ x: 8 })], skills: STARTER_SKILLS });
        expect(unit(b, 'mira').defeated).toBe(false);
        // Knock Mira down through a real hit, then let rounds pass.
        b = { ...b, units: b.units.map(u => (u.id === 'mira' ? { ...u, hp: 0, defeated: true, downed: true, deathSaves: { successes: 0, failures: 0 } } : u)) };
        let rounds = 0;
        while (rounds < 8 && unit(b, 'mira').downed && !unit(b, 'mira').stable) {
            b = endPlayerPhase(b).board;
            const enemyTurn = endTurn(b, 'orc');
            b = enemyTurn.ok ? enemyTurn.board : b;
            rounds += 1;
        }
        const m = unit(b, 'mira');
        expect(m.dead || m.stable || !m.downed).toBe(true);
        expect(b.log.join('\n')).toMatch(/death save/);
    });

    it('lets an adjacent ally stabilize a dying friend', () => {
        let b = sandbox([hero({ saves: { will: 30 } }), mira({ hp: 1 }), orc({ damage: '1d1+5', atkBonus: 30, x: 2, y: 2 })]);
        b = executeAction(b, { actorId: 'orc', type: 'attack', targetId: 'mira' }).board;
        const r = executeAction(b, { actorId: 'pc', type: 'stabilize', targetId: 'mira' });
        expect(r.ok).toBe(true);
        expect(unit(r.board, 'mira').stable).toBe(true);
        const fin = finalizeEncounter(r.board, 'victory');
        expect(fin.unitsFinal.find(u => u.id === 'mira').statuses).toContain('Unconscious (stable)');
    });
});

describe('enemy morale', () => {
    it('routs the rest when the leader falls, and a routed enemy runs or gives up', () => {
        const b = sandbox([
            hero({ damage: '1d1+99', atkBonus: 30 }),
            orc({ id: 'boss', name: 'Orc Warlord', isBoss: true, hp: 10, maxHp: 80 }),
            orc({ id: 'g1', name: 'Goblin', x: 6, y: 6 }),
        ], { rules: { moraleDc: 99 } });
        const r = executeAction(b, { actorId: 'pc', type: 'attack', targetId: 'boss' });
        expect(unit(r.board, 'g1').statuses).toContain('Routed');
        expect(r.board.log.join('\n')).toMatch(/\[MORALE\] Goblin breaks/);
        const act = chooseLocalAiAction(r.board, 'g1');
        expect(act.type).toBe('flee');
        const near = sandbox([hero(), orc({ statuses: ['Routed'] })]);
        expect(chooseLocalAiAction(near, 'orc').type).toBe('surrender');
        const done = executeAction(near, { actorId: 'orc', type: 'surrender' });
        expect(done.board.outcome).toBe('victory');
        expect(finalizeEncounter(done.board).enemies[0].surrendered).toBe(true);
    });

    it('does not check morale for fearless undead', () => {
        const b = sandbox([
            hero({ damage: '1d1+99', atkBonus: 30 }),
            orc({ id: 'boss', name: 'Lich', isBoss: true, hp: 10 }),
            orc({ id: 's', name: 'Skeleton', x: 6, y: 6 }),
        ], { rules: { moraleDc: 99 } });
        const r = executeAction(b, { actorId: 'pc', type: 'attack', targetId: 'boss' });
        expect(unit(r.board, 's').statuses).not.toContain('Routed');
    });
});

describe('boss phases and telegraphs', () => {
    it('enters a bloodied phase at half HP with a better attack', () => {
        const b = sandbox([hero({ damage: '1d1+50', atkBonus: 30 }), orc({ id: 'boss', name: 'Ogre King', isBoss: true, hp: 100, maxHp: 100 })]);
        const r = executeAction(b, { actorId: 'pc', type: 'attack', targetId: 'boss' });
        const boss = unit(r.board, 'boss');
        expect(boss._bloodiedTriggered).toBe(true);
        expect(boss.atkBonus).toBe(5);
        expect(r.board.log.join('\n')).toMatch(/\[BOSS PHASE\]/);
    });

    it('telegraphs an area on round 2 and hits whoever stays in it on its next turn', () => {
        let b = createEncounter({
            seed: 'tele',
            units: [hero({ hp: 200, maxHp: 200 }), orc({ id: 'boss', name: 'Dragon', isBoss: true, hp: 500, maxHp: 500, x: 8, y: 8, atkBonus: -50 })],
            skills: STARTER_SKILLS,
        });
        const cycle = (x) => endTurn(endPlayerPhase(x).board, 'boss').board; // player phase, then the boss's turn
        for (let i = 0; i < 4 && !b.bossTelegraph; i++) b = cycle(b);
        expect(b.bossTelegraph?.cells?.length).toBeGreaterThan(0);
        expect(b.bossTelegraph.cells.some(c => c.x === 1 && c.y === 1)).toBe(true);
        const hpBefore = unit(b, 'pc').hp;
        for (let i = 0; i < 4 && b.bossTelegraph; i++) b = endPlayerPhase(b).board;
        expect(b.bossTelegraph).toBeNull();
        expect(b.log.join('\n')).toMatch(/unleashes/);
        expect(unit(b, 'pc').hp).toBeLessThan(hpBefore);
    });
});

describe('ambush, deployment and rows', () => {
    it('a surprised side loses its first turn', () => {
        const b = createEncounter({ seed: 'amb', units: [hero(), orc()], skills: STARTER_SKILLS, surprise: 'ally' });
        expect(b.activeSide).toBe('enemy');
        expect(b.log.join('\n')).toMatch(/surprised/);
    });

    it('holds every action until deployment is finished', () => {
        const b = createEncounter({ seed: 'dep', units: [hero(), orc({ x: 8 })], skills: STARTER_SKILLS, deployment: true });
        expect(b.phase).toBe('deployment');
        expect(executeAction(b, { actorId: 'pc', type: 'defend' }).ok).toBe(false);
        const go = finishDeployment(b).board;
        expect(executeAction(go, { actorId: 'pc', type: 'defend' }).ok).toBe(true);
    });

    it('screens the Traditional back row from melee while the front row stands', () => {
        const b = sandbox([hero(), orc({ id: 'f' }), orc({ id: 'archer', name: 'Archer', range: 6 })], { mode: 'traditional' });
        expect(rowBlockReason(b, unit(b, 'pc'), unit(b, 'archer'), 1)).toMatch(/back row/);
        expect(previewAction(b, 'pc', { type: 'attack', targetId: 'archer' }).legal).toBe(false);
        expect(previewAction(b, 'pc', { type: 'attack', targetId: 'f' }).legal).toBe(true);
        const bow = sandbox([hero({ range: 6 }), orc({ id: 'f' }), orc({ id: 'archer', range: 6 })], { mode: 'traditional' });
        expect(previewAction(bow, 'pc', { type: 'attack', targetId: 'archer' }).legal).toBe(true);
    });
});

describe('enemy roster', () => {
    it('builds tiered, archetyped stat blocks from names, scaled by level and pacing', () => {
        const low = buildEnemyStatBlock('Goblin Archer', { level: 1 });
        const high = buildEnemyStatBlock('Goblin Archer', { level: 8 });
        expect(low.range).toBeGreaterThan(1);
        expect(high.maxHp).toBeGreaterThan(low.maxHp);
        const boss = buildEnemyStatBlock('Skeleton King', { level: 3 });
        expect(boss.tier).toBe('boss');
        expect(boss.isBoss).toBe(true);
        expect(boss.vulnerabilities).toContain('bludgeoning');
        expect(boss.immunities).toContain('poison');
        const gritty = buildEnemyStatBlock('Bandit', { level: 3, pacing: 'gritty' });
        const std = buildEnemyStatBlock('Bandit', { level: 3 });
        expect(gritty.maxHp).toBeGreaterThan(std.maxHp);
        expect(buildEnemyStatBlock('Sorcerer').abilities.map(a => a.name)).toContain('Fire Bolt');
        expect(buildEnemyStatBlock('Sorcerer').archetypes).not.toContain('brute');
    });

    it('reuses enemies the Narration tracker recorded', () => {
        const r = buildEnemyRoster({
            enemyNames: ['Bandit'],
            narrated: { active: true, enemies: [
                { name: 'Grak', hp: 30, maxHp: 44, defense: 15, skills: [{ name: 'Cleave', effect: 'Melee: 2d6 slashing damage' }], state: 'fighting' },
                { name: 'Rat', state: 'down' },
            ] },
        });
        expect(r.source).toBe('narrated');
        expect(r.enemies).toHaveLength(1);
        expect(r.enemies[0]).toMatchObject({ name: 'Grak', hp: 30, maxHp: 44, ac: 15 });
        expect(r.enemies[0].abilities[0].name).toBe('Cleave');
    });

    it('numbers duplicate names and gives casters a working ranged skill', () => {
        const r = buildEnemyRoster({ enemyNames: ['Wolf', 'Wolf', 'Cult Mage'], partyLevel: 2 });
        expect(r.enemies.map(e => e.name)).toEqual(['Wolf 1', 'Wolf 2', 'Cult Mage']);
        const built = buildCombatUnitFromSheet(r.enemies[2], { id: 'e', side: 'enemy', control: 'ai', registry: STARTER_SKILLS });
        const bolt = Object.values(built.skills)[0];
        expect(bolt.damage).toBeTruthy();
        expect(bolt.mechanics.range).toBe(6);
    });
});

describe('AI around telegraphs', () => {
    it('steps out of a telegraphed area before doing anything else', () => {
        const b = sandbox([hero(), orc({ id: 'boss', isBoss: true, x: 8, y: 8 })]);
        b.bossTelegraph = { bossId: 'boss', cells: [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 0, y: 1 }, { x: 1, y: 1 }, { x: 2, y: 1 }, { x: 1, y: 2 }, { x: 2, y: 2 }, { x: 0, y: 2 }, { x: 2, y: 0 }] };
        const act = chooseLocalAiAction(b, 'pc');
        expect(act.type).toBe('move');
        expect(b.bossTelegraph.cells.some(c => c.x === act.targetCell.x && c.y === act.targetCell.y)).toBe(false);
    });

    it('scales enemy HP with party size', () => {
        const solo = buildEnemyStatBlock('Bandit', { level: 3, partySize: 1 });
        const four = buildEnemyStatBlock('Bandit', { level: 3, partySize: 4 });
        expect(four.maxHp).toBeGreaterThan(solo.maxHp);
    });
});

describe('AI legal options', () => {
    it('lists only legal choices', () => {
        const b = sandbox([hero(), orc({ id: 'near', x: 2, y: 1 }), orc({ id: 'far', x: 9, y: 9 })]);
        const opts = listLegalActions(b, 'pc');
        const strikes = opts.filter(o => o.action.type === 'attack');
        expect(strikes.map(o => o.action.targetId)).toEqual(['near']);
        expect(opts.some(o => o.action.type === 'move')).toBe(true);
        expect(opts.at(-1).action.type).toBe('wait');
    });

    it('uses pacing presets', () => {
        expect(getPacingRules('gritty').deathSaveDc).toBe(12);
        expect(getPacingRules('nope').id).toBe('standard');
    });
});
