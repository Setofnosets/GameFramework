import { describe, it, expect } from 'vitest';
import {
    buildCombatUnitFromSheet,
    buildLoadout,
    parseDiceFromText,
    parseRangeFromText,
} from '../src/core/combat/unit-builder.js';
import {
    createEncounter,
    executeAction,
    finalizeEncounter,
    describeSkillUses,
} from '../src/core/combat/combat-engine.js';
import { STARTER_SKILLS } from '../src/core/rulesets/skill-registry.js';
import { createDefaultPc, rpgSheetModule } from '../src/modules/rpg-sheet.js';
import { economyModule } from '../src/modules/economy-module.js';

const registry = { ...STARTER_SKILLS };

function boardFor(sheet, { items = [], enemy = {} } = {}) {
    const built = buildCombatUnitFromSheet(sheet, { id: 'pc', registry, inventoryItems: items });
    const board = createEncounter({
        mode: 'traditional',
        seed: 'builder-test',
        enforceTurns: false,
        skills: { ...registry, ...built.skills },
        units: [
            built.unit,
            { id: 'e1', name: 'Orc', side: 'enemy', hp: 500, maxHp: 500, ac: 5, ...enemy },
        ],
    });
    return { board, built };
}

describe('combat unit builder', () => {
    it('parses dice and range from ability text', () => {
        expect(parseDiceFromText('Recover 1d8 + level HP.', 4)).toBe('1d8+4');
        expect(parseDiceFromText('Deal 2d6 - 1 cold damage')).toBe('2d6-1');
        expect(parseDiceFromText('No dice here')).toBe('');
        expect(parseRangeFromText('range 30 ft')).toBe(6);
        expect(parseRangeFromText('8 cells')).toBe(8);
        expect(parseRangeFromText('Touch: heal')).toBe(1);
    });

    it("loads the sheet's own abilities, cantrips and spells instead of the starter placeholder", () => {
        const pc = createDefaultPc('Aria');
        pc.skillIds = ['power_strike', 'frost_cone', 'mend_wounds']; // legacy saved sheet
        const { skillIds, skillMeta, abilityUses } = buildLoadout(pc, registry);
        const names = skillIds.map(id => skillMeta[id].name);
        expect(names).toEqual(expect.arrayContaining(['Second Wind', 'Spark', 'Frost Cone', 'Mend Wounds', 'Lightning Bolt']));
        expect(skillIds).not.toContain('power_strike');
        expect(skillMeta.spark.unlimited).toBe(true);
        expect(skillMeta.lightning_line.slotLevel).toBe(2);
        expect(abilityUses.second_wind).toMatchObject({ cur: 1, max: 1, name: 'Second Wind', encounterOnly: true });
    });

    it('infers executable mechanics for abilities the registry does not know', () => {
        const pc = createDefaultPc('Aria');
        const { skills, unresolved } = buildLoadout(pc, registry);
        expect(skills.second_wind.heal).toBe('1d8+1');
        expect(skills.spark.damage).toBe('1d6');
        expect(skills.spark.range).toBe(6);
        expect(unresolved).toEqual(expect.arrayContaining(['Second Wind', 'Spark']));
    });

    it('keeps class-granted skillIds and gives party members their own loadout', () => {
        const member = { name: 'Bram', hp: 20, maxHp: 20, abilities: [{ name: 'Shield Bash', category: 'Active', effect: 'Melee: 1d6+2 damage.' }], skillIds: ['war_cry'] };
        const { unit } = buildCombatUnitFromSheet(member, { id: 'bram', registry });
        expect(unit.skillIds).toEqual(expect.arrayContaining(['shield_bash', 'war_cry']));
        expect(unit.abilityUses.war_cry).toMatchObject({ cur: 1, max: 1 });
    });

    it('keeps noncombat skills off the board and passives out of the action list', () => {
        const sheet = { name: 'X', abilities: [
            { name: 'Haggle', category: 'Noncombat', effect: 'Better prices.' },
            { name: 'Thick Hide', category: 'Passive', effect: 'Passive: tough skin.' },
        ] };
        const { skillIds, passives } = buildLoadout(sheet, registry);
        expect(skillIds).toEqual([]);
        expect(passives).toEqual(['thick_hide']);
    });
});

describe('combat resources', () => {
    it('spends limited ability uses and blocks the skill at zero', () => {
        const pc = createDefaultPc('Aria');
        pc.hp = 5;
        const { board } = boardFor(pc);
        const unit = board.units[0];
        expect(describeSkillUses(unit, board.skills.second_wind, 'second_wind')).toBe('1/1');
        let res = executeAction(board, { actorId: 'pc', type: 'skill', skillId: 'second_wind', targetId: 'pc' });
        expect(res.ok).toBe(true);
        expect(res.board.units[0].abilityUses.second_wind.cur).toBe(0);
        expect(res.board.units[0].hp).toBeGreaterThan(5);
        res = executeAction(res.board, { actorId: 'pc', type: 'skill', skillId: 'second_wind', targetId: 'pc' });
        expect(res.ok).toBe(false);
        expect(res.reason).toMatch(/no uses left/);
    });

    it('spends the slot level from the sheet and leaves cantrips at will', () => {
        const pc = createDefaultPc('Aria');
        const { board } = boardFor(pc);
        let res = executeAction(board, { actorId: 'pc', type: 'skill', skillId: 'lightning_line', targetId: 'e1' });
        expect(res.ok).toBe(true);
        expect(res.board.units[0].spellSlots[2].cur).toBe(1);
        for (let i = 0; i < 4; i++) res = executeAction(res.board, { actorId: 'pc', type: 'skill', skillId: 'spark', targetId: 'e1' });
        expect(res.ok).toBe(true);
        expect(describeSkillUses(res.board.units[0], res.board.skills.spark, 'spark')).toBe('at will');
    });

    it('uses carried consumables, counts them down and reports them at the end', () => {
        const pc = createDefaultPc('Aria');
        pc.hp = 3;
        const items = [{ id: 'potion', name: 'Healing Potion', category: 'consumable', qty: 1, effect: { heal: '2d4+2' } }];
        const { board } = boardFor(pc, { items });
        let res = executeAction(board, { actorId: 'pc', type: 'use_item', itemId: 'potion', targetId: 'pc' });
        expect(res.ok).toBe(true);
        expect(res.board.units[0].items[0].qty).toBe(0);
        const again = executeAction(res.board, { actorId: 'pc', type: 'use_item', itemId: 'potion', targetId: 'pc' });
        expect(again.ok).toBe(false);
        const outcome = finalizeEncounter(res.board, 'victory');
        expect(outcome.unitsFinal[0].itemsUsed).toEqual([{ id: 'potion', name: 'Healing Potion', used: 1, usesCharges: false }]);
    });

    it('writes slots and rest-based ability uses back to the sheet, and consumed items to the inventory', () => {
        const pc = createDefaultPc('Aria');
        pc.abilities.push({ id: 'arcane_ward', name: 'Arcane Ward', category: 'Active', uses: 2, maxUses: 2, effect: 'Bonus action (2/day): +2 AC for 2 rounds.' });
        const { board } = boardFor(pc);
        let b = executeAction(board, { actorId: 'pc', type: 'skill', skillId: 'arcane_ward', targetId: 'pc' }).board;
        expect(b.units[0].statuses.some(s => s.name === 'Arcane Ward' && s.acBonus === 2)).toBe(true);
        b = executeAction(b, { actorId: 'pc', type: 'skill', skillId: 'frost_cone', targetId: 'e1' }).board;
        b = executeAction(b, { actorId: 'pc', type: 'skill', skillId: 'second_wind', targetId: 'pc' }).board;
        const outcome = finalizeEncounter(b, 'victory');

        const sheetState = { ...rpgSheetModule.empty(), pc };
        const { state } = rpgSheetModule.apply(sheetState, { combatWriteback: outcome });
        expect(state.pc.spellSlots[1].cur).toBe(2);
        expect(state.pc.spellSlots[1].spells.length).toBe(2);
        expect(state.pc.abilities.find(a => a.name === 'Arcane Ward').uses).toBe(1);
        // Per-encounter abilities refill, so they are not written back as spent.
        expect(state.pc.abilities.find(a => a.name === 'Second Wind').uses).toBe(1);

        const eco = { ...economyModule.empty(), items: [
            { id: 'potion', name: 'Healing Potion', category: 'consumable', qty: 3 },
            { id: 'wand', name: 'Wand', category: 'consumable', qty: 1, charges: 5 },
        ] };
        const after = economyModule.apply(eco, { consumeItems: [{ id: 'potion', n: 2 }, { id: 'wand', n: 1 }] }).state;
        expect(after.items.find(i => i.id === 'potion').qty).toBe(1);
        expect(after.items.find(i => i.id === 'wand').charges).toBe(4);
    });
});
