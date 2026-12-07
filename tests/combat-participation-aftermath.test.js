import { describe, it, expect } from 'vitest';
import {
    createEncounter,
    setUnitObserving,
    chooseLocalAiAction,
    surrenderEncounter,
    switchSidesEncounter,
    finalizeEncounter,
} from '../src/core/combat/combat-engine.js';
import { rpgSheetModule, hasFightingPlayer } from '../src/modules/rpg-sheet.js';

describe('PR #34 Combat Participation (Observer, Surrender, Defection) & PR #35 Defeat Aftermath', () => {
    it('excludes observing PC from enemy AI targeting and supports voluntary surrender & defection', () => {
        const board = createEncounter({
            mode: 'traditional',
            units: [
                { id: 'pc', name: 'Hero', side: 'ally', hp: 30, maxHp: 30 },
                { id: 'e1', name: 'Bandit', side: 'enemy', hp: 20, maxHp: 20 },
            ],
        });

        const obs = setUnitObserving(board, 'pc', true).board;
        expect(obs.units[0].observing).toBe(true);
        // Enemy AI ignores observing PC
        expect(chooseLocalAiAction(obs, 'e1')).toBeNull();

        const surr = surrenderEncounter(obs).board;
        expect(surr.finished).toBe(true);
        expect(surr.outcome).toBe('surrender');

        const def = switchSidesEncounter(board, 'pc').board;
        expect(def.finished).toBe(true);
        expect(def.outcome).toBe('defected');
        expect(def.units[0].switchedSides).toBe(true);
    });

    it('detects defeat aftermath via hasFightingPlayer and stamps Defeated status at 0 HP', () => {
        const st = rpgSheetModule.empty();
        expect(hasFightingPlayer(st)).toBe(true);

        st.pc.hp = 0;
        st.pc.statuses = ['Defeated'];
        expect(hasFightingPlayer(st)).toBe(false);

        const board = createEncounter({
            mode: 'traditional',
            units: [
                { id: 'pc', name: 'Hero', side: 'ally', hp: 0, maxHp: 30 },
                { id: 'e1', name: 'Bandit', side: 'enemy', hp: 15, maxHp: 20 },
            ],
        });
        const out = finalizeEncounter(board, 'defeat');
        expect(out.unitsFinal[0].statuses).toContain('Defeated');
    });
});
