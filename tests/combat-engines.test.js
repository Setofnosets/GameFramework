import { describe, it, expect } from 'vitest';
import { getAoeCells, hasLineOfSight } from '../src/core/combat/aoe.js';
import { createEncounter, previewAction, executeAction, finalizeEncounter } from '../src/core/combat/combat-engine.js';
import { createLewdEncounter, listLegalLewdActions, executeLewdAction, triggerSafeWord } from '../src/core/combat/lewd-combat.js';

describe('AOE Geometry (Burst, Cone, Line) & LOS', () => {
    const grid = {
        width: 10,
        height: 10,
        cells: Array.from({ length: 10 }, () => Array.from({ length: 10 }, () => 'open')),
    };

    it('computes burst, directional cone, and line AOE cells and respects wall LOS', () => {
        const burst = getAoeCells({ shape: 'burst', origin: { x: 1, y: 1 }, target: { x: 4, y: 4 }, radius: 1, grid });
        expect(burst.length).toBe(9);

        const cone = getAoeCells({ shape: 'cone', origin: { x: 2, y: 5 }, target: { x: 5, y: 5 }, length: 3, grid });
        expect(cone.some(c => c.x === 4 && c.y === 5)).toBe(true);
        expect(cone.some(c => c.x === 1 && c.y === 5)).toBe(false);

        const line = getAoeCells({ shape: 'line', origin: { x: 1, y: 5 }, target: { x: 6, y: 5 }, length: 4, grid });
        expect(line.length).toBe(4);

        const walled = structuredClone(grid);
        walled.cells[5][3] = 'wall';
        expect(hasLineOfSight(walled, { x: 1, y: 5 }, { x: 5, y: 5 })).toBe(false);
    });
});

describe('Tactical & Traditional Combat Engine (APR, Save DC, AOE, Resource Ledger)', () => {
    it('resolves Multiattack/APR, Spell Save DC, AOE, Action Previews, and Resource Ledger deterministically', () => {
        const board = createEncounter({
            mode: 'tactical',
            gridSize: 10,
            seed: 'test_seed_1',
            units: [
                { id: 'pc', name: 'Hero', side: 'ally', x: 2, y: 5, hp: 30, maxHp: 30, ac: 14, attacksPerRound: 2, iterativeBonuses: [9, 4], damage: '1d8+4', range: 1, skillIds: ['frost_cone'] },
                { id: 'e1', name: 'Goblin', side: 'enemy', x: 3, y: 5, hp: 20, maxHp: 20, ac: 12, saves: { fort: 1, ref: 1, will: 0 } },
            ],
        });

        const prev = previewAction(board, 'pc', { type: 'multiattack', targetId: 'e1' });
        expect(prev.legal).toBe(true);
        expect(prev.attacks).toBe(2);
        expect(prev.hitPct).toBeGreaterThan(50);

        const afterAtk = executeAction(board, { actorId: 'pc', type: 'multiattack', targetId: 'e1' });
        expect(afterAtk.ok).toBe(true);
        expect(afterAtk.board.log.some(l => l.includes('strike #2'))).toBe(true);

        // Cast Frost Cone (Cone AOE + REF Save DC 14 + Level 1 Spell Slot)
        const afterSpell = executeAction(board, { actorId: 'pc', type: 'skill', skillId: 'frost_cone', targetCell: { x: 4, y: 5 } });
        expect(afterSpell.ok).toBe(true);
        expect(afterSpell.board.units[0].spellSlots[1].cur).toBe(2);
        expect(afterSpell.board.resourceLedger.spent.length).toBe(1);
        expect(afterSpell.board.log.some(l => l.includes('REF save'))).toBe(true);

        const outcome = finalizeEncounter(afterSpell.board, 'victory');
        expect(outcome.resourceLedger.spent.length).toBe(1);
        expect(outcome.narratorSummary).toContain('victory');
    });
});

describe('Opt-In Lewd Combat Engine', () => {
    it('enforces hard consent limits unconditionally and supports idempotent Safe Word / Stop', () => {
        const board = createLewdEncounter({
            mode: 'duel',
            seed: 'lewd_seed',
            participants: [
                { id: 'pc', name: 'Alex', stamina: 2, hardLimits: ['bondage'] },
                { id: 'p1', name: 'Sera', stamina: 2, hardLimits: [] },
            ],
        });

        const legal = listLegalLewdActions(board, 'pc', 'p1');
        expect(legal.some(t => t.id === 'bind')).toBe(false);

        const blocked = executeLewdAction(board, { actorId: 'pc', targetId: 'p1', techniqueId: 'bind' });
        expect(blocked.ok).toBe(false);

        const ok = executeLewdAction(board, { actorId: 'pc', targetId: 'p1', techniqueId: 'kiss' });
        expect(ok.ok).toBe(true);
        expect(ok.board.participants[1].arousal).toBeGreaterThan(0);

        const stopped = triggerSafeWord(ok.board);
        expect(stopped.board.finished).toBe(true);
        expect(stopped.board.safeWordTriggered).toBe(true);
        expect(stopped.board.outcome).toBe('stopped');
    });
});
