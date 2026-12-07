import { describe, it, expect } from 'vitest';
import {
    createEmptyEconomy,
    addItem,
    equipItem,
    computeEquipmentBonuses,
    useConsumable,
    registerShop,
    buyItem,
    sellItem,
} from '../src/core/economy/economy.js';
import { factionsModule, deriveDisposition } from '../src/modules/factions.js';

describe('Deterministic Inventory, Consumables & Shop Engine', () => {
    it('equips gear, aggregates bonuses, uses consumables with [PLAYER_ACTION], and enforces shop math', () => {
        let st = createEmptyEconomy(); // 50 gold
        st = addItem(st, { id: 'sword', name: 'Iron Blade', category: 'weapon', value: 20, bonuses: { atk: 2, dmg: 3 } });
        st = addItem(st, { id: 'pot', name: 'Healing Draught', category: 'consumable', qty: 2, value: 10, effect: { heal: 15 } });

        st = equipItem(st, 'sword', true).state;
        expect(computeEquipmentBonuses(st)).toMatchObject({ atk: 2, dmg: 3 });

        const used = useConsumable(st, 'pot', 'Hero');
        expect(used.ok).toBe(true);
        expect(used.state.items.find(i => i.id === 'pot').qty).toBe(1);
        expect(used.state.pendingPlayerActions[0]).toContain('Healing Draught');

        st = registerShop(used.state, {
            id: 'smith',
            name: 'Blacksmith',
            markup: 1.0,
            sellRatio: 0.5,
            stock: [{ id: 'shield', name: 'Oak Shield', category: 'armor', value: 40, qty: 1, bonuses: { ac: 2 } }],
        });

        const bought = buyItem(st, 'smith', 'shield', 1);
        expect(bought.ok).toBe(true);
        expect(bought.state.currency.gold).toBe(10);

        // Insufficient funds rejected
        const tooExpensive = buyItem(bought.state, 'smith', 'shield', 1);
        expect(tooExpensive.ok).toBe(false);

        const sold = sellItem(bought.state, 'smith', 'sword', 1);
        expect(sold.ok).toBe(true);
        expect(sold.state.currency.gold).toBe(20);
    });
});

describe('Structured Faction & Heat Tracker', () => {
    it('clamps reputation/heat and derives disposition tiers automatically', () => {
        expect(deriveDisposition(-60)).toBe('Hostile');
        expect(deriveDisposition(65)).toBe('Allied');

        let st = factionsModule.empty();
        st = factionsModule.apply(st, {
            upsert: [{ name: 'Silver Dawn', reputation: 25, heat: 10, territory: 'Northgate' }],
        }).state;
        expect(st.factions.silver_dawn.disposition).toBe('Friendly');

        st = factionsModule.apply(st, {
            upsert: [{ name: 'Silver Dawn', reputationDelta: -90, heatDelta: 45 }],
        }).state;
        expect(st.factions.silver_dawn.disposition).toBe('Hostile');
        expect(st.factions.silver_dawn.heat).toBe(55);
    });
});
