import { describe, it, expect } from 'vitest';
import {
    createSeededRng,
    rollFormula,
    rollD20WithAdvantage,
    resolveCommittedRoll,
} from '../src/core/dice/dice.js';
import {
    resolveCombatVariables,
    evaluateCombatCondition,
    evaluateCombatScale,
    executeEffectTemplate,
} from '../src/core/combat/effect-template.js';
import {
    TERRAIN_THEMES,
    generateProceduralTerrain,
    getReachableCells,
    getTargetableCells,
} from '../src/core/combat/procedural-terrain.js';
import {
    createEncounter,
    beginDeployment,
    deployUnit,
    finishDeployment,
    executeAction,
    advanceRound,
    declareBossTelegraph,
    triggerBossBloodiedPhase,
    tryUseLegendaryResistance,
} from '../src/core/combat/combat-engine.js';
import {
    rpgSheetModule,
    decayTimedStatuses,
    computeQuestFrustration,
    dispatchBenchMission,
    resolveBenchMissions,
} from '../src/modules/rpg-sheet.js';

describe('Batch B: Compound Dice, Advantage & d100 Roll-Under', () => {
    it('parses and rolls compound formulas and flat numbers deterministically', () => {
        const rng = createSeededRng('compound_1');
        const res = rollFormula('1d8+1d6+3', rng);
        expect(res.count).toBe(2);
        expect(res.sides).toBe(8);
        expect(res.rolls.length).toBe(2);
        expect(res.modifier).toBe(3);
        expect(res.total).toBe(res.rolls[0] + res.rolls[1] + 3);

        const res2 = rollFormula('2d6-1+1d4', createSeededRng('compound_2'));
        expect(res2.count).toBe(3);
        expect(res2.modifier).toBe(-1);
        expect(res2.total).toBe(res2.rolls.reduce((a, b) => a + b, 0) - 1);

        const flat = rollFormula('15');
        expect(flat).toEqual({ formula: '15', count: 0, sides: 0, rolls: [], modifier: 15, total: 15 });
    });

    it('supports rollD20WithAdvantage for normal, advantage, and disadvantage', () => {
        const adv = rollD20WithAdvantage('advantage', createSeededRng('adv_1'));
        expect(adv.rolls.length).toBe(2);
        expect(adv.chosen).toBe(Math.max(adv.rolls[0], adv.rolls[1]));

        const dis = rollD20WithAdvantage('disadvantage', createSeededRng('dis_1'));
        expect(dis.rolls.length).toBe(2);
        expect(dis.chosen).toBe(Math.min(dis.rolls[0], dis.rolls[1]));

        const norm = rollD20WithAdvantage('normal', createSeededRng('norm_1'));
        expect(norm.rolls.length).toBe(1);
        expect(norm.chosen).toBe(norm.rolls[0]);
    });

    it('auto-detects d100 roll-under (lte) vs d20 roll-over (gte) in resolveCommittedRoll', () => {
        const d100Res = resolveCommittedRoll({
            who: 'Investigator',
            forAction: 'Spot Hidden',
            formula: '1d100',
            dc: 75,
            rng: createSeededRng('d100_test'),
        });
        expect(d100Res.ok).toBe(true);
        expect(d100Res.compare).toBe('lte');
        expect(d100Res.margin).toBe(75 - d100Res.total);
        expect(d100Res.verdict).toBe(d100Res.total <= 75 ? (d100Res.natural === 1 ? 'crit_success' : 'success') : 'fail');

        const d20Res = resolveCommittedRoll({
            who: 'Hero',
            forAction: 'Athletics',
            formula: '1d20',
            dc: 12,
            rng: createSeededRng('d20_test'),
        });
        expect(d20Res.compare).toBe('gte');
    });
});

describe('Batch B: Effect Template Engine & @Variables', () => {
    it('resolves @variables, conditions, scaling, and canonical primitives including overkill-capped drain & transform', () => {
        const board = createEncounter({
            seed: 'eff_test',
            units: [
                { id: 'pc', name: 'Hero', side: 'ally', hp: 10, maxHp: 20, x: 2, y: 2, level: 3 },
                { id: 'e1', name: 'Goblin', side: 'enemy', hp: 4, maxHp: 12, x: 3, y: 2 },
                { id: 'e2', name: 'Orc', side: 'enemy', hp: 18, maxHp: 18, x: 5, y: 2 },
            ],
        });

        const caster = board.units[0];
        const target = board.units[1];
        const vars = resolveCombatVariables(board, caster, target);
        expect(vars['@enemies']).toBe(2);
        expect(vars['@outnumbered']).toBe(1);
        expect(vars['@adjacentEnemies']).toBe(1);
        expect(vars['@hpPct']).toBe(50);
        expect(vars['@level']).toBe(3);

        expect(evaluateCombatCondition({ var: '@outnumbered', op: '>=', value: 1 }, vars)).toBe(true);
        expect(evaluateCombatScale({ var: '@level', factor: 2, base: 1, cap: 10 }, vars)).toBe(7);

        const rng = createSeededRng('eff_rng');
        executeEffectTemplate(board, {
            caster,
            target,
            targetCell: { x: 4, y: 4 },
            primitives: [
                { op: 'drain', to: '$target', amount: '10', ratio: 1 },
                { op: 'status', to: '$caster', status: { name: 'Iron Skin', rounds: 2, acBonus: 2 } },
                { op: 'terrain', terrain: 'hazard' },
                { op: 'summon', unit: { name: 'Spirit Wolf', maxHp: 10 } },
                { op: 'transform', to: '$caster', form: { id: 'wolf', name: 'Dire Wolf', ac: 16, damage: '2d6+3', duration: { rounds: 1 } } },
                { op: 'log', message: 'Outnumbered by @outnumbered!' },
            ],
            rng,
        });

        // Drain dealt 10 to 4 HP goblin -> overkill-capped heal of +4 HP (10 -> 14)
        expect(target.hp).toBe(-6);
        expect(caster.hp).toBe(14);
        expect(caster.statuses.some(s => s.name === 'Iron Skin')).toBe(true);
        expect(board.grid.cells[4][4]).toBe('hazard');
        expect(board.units.some(u => u.name === 'Spirit Wolf')).toBe(true);
        expect(caster._priorForm).toBeTruthy();
        expect(caster.ac).toBe(16);
        // Summoning Spirit Wolf balanced 2 allies vs 2 enemies -> @outnumbered is now 0
        expect(board.log.some(l => l.includes('Outnumbered by 0!'))).toBe(true);
    });
});

describe('Batch B: Procedural Terrain & Reachable/Targetable Cells', () => {
    it('generates themed terrain with open spawn lanes and computes reachable/targetable cells', () => {
        expect(TERRAIN_THEMES).toContain('dungeon');
        const grid = generateProceduralTerrain({ size: 10, theme: 'forest', density: 0.3, rng: createSeededRng('terr_1') });
        expect(grid.width).toBe(10);
        for (let y = 0; y < 10; y++) {
            expect(grid.cells[y][0]).toBe('open');
            expect(grid.cells[y][1]).toBe('open');
            expect(grid.cells[y][8]).toBe('open');
            expect(grid.cells[y][9]).toBe('open');
        }

        const board = createEncounter({
            seed: 'reach_1',
            terrainTheme: 'dungeon',
            units: [{ id: 'pc', name: 'Hero', side: 'ally', x: 1, y: 5, move: 3, range: 2 }],
        });
        const reach = getReachableCells(board, board.units[0]);
        expect(reach.length).toBeGreaterThan(0);
        const targetable = getTargetableCells(board, board.units[0], 2);
        expect(targetable.length).toBeGreaterThan(0);
    });
});

describe('Batch B: Combat Engine Deployment, Initiative, DoT, Hazard, Boss & Consumables', () => {
    it('supports Deployment Phase, Initiative order, DoT/Hazard ticking, Boss features, Consumables & Willpower switch_side', () => {
        let board = createEncounter({
            seed: 'deep_combat',
            turnStyle: 'initiative',
            terrain: [{ x: 1, y: 1, type: 'hazard' }],
            units: [
                { id: 'pc', name: 'Hero', side: 'ally', hp: 20, maxHp: 30, x: 1, y: 1, init: 5 },
                { id: 'boss', name: 'Dragon', side: 'enemy', hp: 40, maxHp: 100, willpower: 5, maxWillpower: 20, x: 6, y: 5, isBoss: true, legendaryResistances: 1 },
            ],
        });

        expect(board.turnStyle).toBe('initiative');
        expect(board.initiativeOrder.length).toBe(2);

        // Deployment phase
        board = beginDeployment(board).board;
        expect(board.phase).toBe('deployment');
        const dep = deployUnit(board, 'pc', 1, 1);
        expect(dep.ok).toBe(true);
        board = finishDeployment(dep.board).board;
        expect(board.phase).toBe('combat');

        // Boss Telegraph, Bloodied Phase & Legendary Resistance
        board = declareBossTelegraph(board, 'boss', { name: 'Fire Breath', damage: '4d6' }).board;
        expect(board.bossTelegraph?.name).toBe('Fire Breath');
        const blood = triggerBossBloodiedPhase(board, 'boss', { phaseName: 'Inferno', atkBonus: 2 });
        expect(blood.triggered).toBe(true);
        board = blood.board;
        expect(tryUseLegendaryResistance(board, board.units[1])).toBe(true);
        expect(board.units[1].legendaryResistances).toBe(0);

        // Consumable item use
        const itemRes = executeAction(board, {
            actorId: 'pc',
            type: 'use_item',
            item: { id: 'pot_1', name: 'Healing Potion', heal: '10' },
        });
        expect(itemRes.ok).toBe(true);
        board = itemRes.board;
        expect(board.units[0].hp).toBe(30);
        expect(board.resourceLedger.spent.some(s => s.type === 'item' && s.itemName === 'Healing Potion')).toBe(true);

        // Add DoT status and advance round (ticks both DoT and hazard at (1,1))
        board.units[0].statuses.push({ name: 'Burn', rounds: 2, dotDice: '1d4' });
        const hpBefore = board.units[0].hp;
        board = advanceRound(board);
        expect(board.units[0].hp).toBeLessThan(hpBefore);
        expect(board.units[0].statuses.find(s => s.name === 'Burn')?.rounds).toBe(1);
    });
});

describe('Batch B: RPG Sheet Status Decay, Quest Frustration & Bench Missions', () => {
    it('decays timed statuses, computes continuous quest frustration, and dispatches/resolves bench missions', () => {
        let state = rpgSheetModule.empty();
        state.pc.statuses = [
            { name: 'Fatigued', remainingHours: 3, durationHours: 3 },
            { name: 'Blessed', remainingHours: 8, durationHours: 8 },
            'PermanentScar',
        ];
        const decayed = decayTimedStatuses(state, 4);
        expect(decayed.expired.map(e => e.name)).toContain('Fatigued');
        expect(decayed.state.pc.statuses.some(s => typeof s === 'object' && s.name === 'Blessed' && s.remainingHours === 4)).toBe(true);
        expect(decayed.state.pc.statuses).toContain('PermanentScar');

        // Quest frustration curve
        const quest = { title: 'Deliver Letter', deadline: 'Day 2, 12:00' };
        expect(computeQuestFrustration(quest, 'Day 2, 00:00')).toBeLessThan(0);
        expect(computeQuestFrustration(quest, 'Day 2, 12:00')).toBe(0);
        expect(computeQuestFrustration(quest, 'Day 3, 00:00')).toBeGreaterThan(0);

        // Bench mission via apply()
        state = rpgSheetModule.apply(state, {
            partyAdd: [{ id: 'lyra', name: 'Lyra', level: 3 }],
        }).state;
        state = rpgSheetModule.apply(state, { benchKey: 'lyra', benchReason: 'Scouting' }).state;
        const disp = dispatchBenchMission(state, 'lyra', { title: 'Scout Ruins', durationHours: 4, difficulty: 10 });
        expect(disp.ok).toBe(true);
        const res = resolveBenchMissions(disp.state, 5, createSeededRng('bench_1'));
        expect(res.completed.length).toBe(1);
        expect(res.completed[0].memberName).toBe('Lyra');
    });
});
