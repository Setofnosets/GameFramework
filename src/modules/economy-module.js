/**
 * Store wrapper for the Deterministic Inventory, Consumables, Economy & Shop Engine.
 * Pure JS — zero DOM/SillyTavern dependencies.
 */

import { deepClone } from '../core/store/json-patch.js';
import {
    createEmptyEconomy,
    addItem,
    removeItem,
    equipItem,
    useConsumable,
    adjustCurrency,
    registerShop,
    buyItem,
    sellItem,
} from '../core/economy/economy.js';

export const economyModule = {
    id: 'economy',
    label: 'Inventory, Economy & Shops',

    empty: createEmptyEconomy,

    apply(prevState, delta) {
        let state = deepClone(prevState || createEmptyEconomy());
        const applied = [];
        const notes = [];
        if (!delta || typeof delta !== 'object') return { state, applied, notes };

        if (Array.isArray(delta.addItems)) {
            for (const item of delta.addItems) {
                state = addItem(state, item);
                applied.push(`+${item.name}`);
            }
        }
        if (Array.isArray(delta.removeItems)) {
            for (const r of delta.removeItems) {
                state = removeItem(state, r.id, r.qty);
                applied.push(`-${r.id}`);
            }
        }
        if (Array.isArray(delta.consumeItems)) {
            for (const c of delta.consumeItems) {
                const n = Math.max(0, Math.floor(Number(c?.n) || 0));
                const item = state.items.find(i => i.id === c?.id);
                if (!item || !n) continue;
                if (typeof item.charges === 'number') {
                    item.charges = Math.max(0, item.charges - n);
                } else {
                    state = removeItem(state, item.id, n);
                }
                applied.push(`Used ${n}x ${item.name} in combat`);
            }
        }
        if (delta.equip) {
            const res = equipItem(state, delta.equip.id, delta.equip.equipped);
            state = res.state;
            if (res.ok) applied.push(`${delta.equip.equipped ? 'Equipped' : 'Unequipped'} ${res.item.name}`);
        }
        if (delta.use) {
            const res = useConsumable(state, delta.use.id, delta.use.targetName);
            state = res.state;
            if (res.ok) applied.push(res.beat);
            else notes.push(res.error);
        }
        if (delta.currencyDelta && typeof delta.currencyDelta === 'object') {
            for (const [curr, d] of Object.entries(delta.currencyDelta)) {
                state = adjustCurrency(state, curr, d);
                applied.push(`${curr} ${d >= 0 ? '+' : ''}${d}`);
            }
        }
        if (delta.registerShop) {
            state = registerShop(state, delta.registerShop);
            applied.push(`Shop: ${delta.registerShop.name}`);
        }
        if (delta.buy) {
            const res = buyItem(state, delta.buy.shopId, delta.buy.itemId, delta.buy.qty);
            state = res.state;
            if (res.ok) applied.push(`Bought ${delta.buy.itemId} (-${res.cost})`);
            else notes.push(res.error);
        }
        if (delta.sell) {
            const res = sellItem(state, delta.sell.shopId, delta.sell.itemId, delta.sell.qty);
            state = res.state;
            if (res.ok) applied.push(`Sold ${delta.sell.itemId} (+${res.payout})`);
            else notes.push(res.error);
        }
        if (delta.consumePlayerActions) {
            state.pendingPlayerActions = [];
        }

        return { state, applied, notes };
    },

    projectForPrompt(state) {
        if (!state) return null;
        const curr = Object.entries(state.currency || {}).map(([k, v]) => `${v} ${k}`).join(', ');
        const equipped = (state.items || []).filter(i => i.equipped).map(i => `${i.name} [${i.rarity}]`);
        const consumables = (state.items || []).filter(i => i.category === 'consumable').map(i => `${i.name} x${i.qty}`);
        const lines = [];
        if (curr) lines.push(`Currency: ${curr}`);
        if (equipped.length) lines.push(`Equipped: ${equipped.join(', ')}`);
        if (consumables.length) lines.push(`Consumables: ${consumables.join(', ')}`);

        const actions = state.pendingPlayerActions || [];
        if (actions.length) {
            lines.push(`Recent Player HUD Actions: ${actions.join(' | ')}`);
        }
        if (!lines.length) return null;
        return {
            fullText: `<Inventory_Summary>\n${lines.join('\n')}\n</Inventory_Summary>`,
            compactText: `<Inventory_Summary>${curr}${equipped.length ? ` | Equipped: ${equipped.join(', ')}` : ''}</Inventory_Summary>`,
        };
    },
};
