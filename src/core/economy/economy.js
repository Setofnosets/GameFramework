/**
 * Deterministic Inventory, Consumables, Economy & Shop Engine.
 * Supports clickable Equip/Unequip, Consumable Use (with [PLAYER_ACTION] beat),
 * currency management, and Shop Buy/Sell math.
 * Pure JS — zero DOM/SillyTavern dependencies.
 */

import { deepClone } from '../store/json-patch.js';

function slugId(name) {
    return String(name || 'item').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '') || 'item';
}

export function createEmptyEconomy() {
    return {
        currency: { gold: 50 },
        capacity: 20,
        items: [],
        shops: {},
        pendingPlayerActions: [],
    };
}

export function addItem(prevState, item) {
    const state = deepClone(prevState || createEmptyEconomy());
    const name = String(item?.name || '').trim();
    if (!name) return state;

    const qty = Math.max(1, Number(item.qty) || 1);
    const category = item.category || 'gear';
    const rarity = item.rarity || 'Common';

    const existing = state.items.find(
        i => i.name.toLowerCase() === name.toLowerCase() && i.category === category && i.rarity === rarity && !i.equipped
    );
    if (existing && (category === 'consumable' || category === 'gear')) {
        existing.qty += qty;
        return state;
    }

    let id = item.id || slugId(name);
    while (state.items.some(i => i.id === id)) id += '_2';

    state.items.push({
        id,
        name,
        category,
        rarity,
        qty,
        weight: Number(item.weight) || 1,
        value: Math.max(0, Number(item.value) || 0),
        equipped: Boolean(item.equipped),
        charges: item.charges ?? null,
        maxCharges: item.maxCharges ?? null,
        bonuses: item.bonuses && typeof item.bonuses === 'object' ? { ...item.bonuses } : {},
        effect: item.effect || null, // e.g. { heal: 15, willpower: 5, cure: 'poison' }
        description: String(item.description || ''),
    });
    return state;
}

export function removeItem(prevState, itemId, qty = 1) {
    const state = deepClone(prevState || createEmptyEconomy());
    const idx = state.items.findIndex(i => i.id === itemId);
    if (idx === -1) return state;
    const n = Math.max(1, Number(qty) || 1);
    if (state.items[idx].qty > n) {
        state.items[idx].qty -= n;
    } else {
        state.items.splice(idx, 1);
    }
    return state;
}

export function equipItem(prevState, itemId, equipped = true) {
    const state = deepClone(prevState || createEmptyEconomy());
    const item = state.items.find(i => i.id === itemId);
    if (!item) return { state, ok: false, error: 'Item not found' };
    item.equipped = Boolean(equipped);
    return { state, ok: true, item };
}

export function computeEquipmentBonuses(state) {
    const totals = { ac: 0, atk: 0, dmg: 0, maxHp: 0, maxWillpower: 0 };
    for (const item of state?.items || []) {
        if (!item.equipped || !item.bonuses) continue;
        for (const [k, v] of Object.entries(item.bonuses)) {
            const n = Number(v);
            if (Number.isFinite(n)) totals[k] = (totals[k] || 0) + n;
        }
    }
    return totals;
}

/**
 * Deterministically consumes 1 charge or 1 qty of an item and queues a [PLAYER_ACTION] beat.
 */
export function useConsumable(prevState, itemId, targetName = 'Self') {
    const state = deepClone(prevState || createEmptyEconomy());
    const idx = state.items.findIndex(i => i.id === itemId);
    if (idx === -1) return { state, ok: false, error: 'Item not found' };
    const item = state.items[idx];

    if (typeof item.charges === 'number') {
        if (item.charges <= 0) return { state, ok: false, error: 'No charges remaining' };
        item.charges -= 1;
    } else {
        if (item.qty <= 0) return { state, ok: false, error: 'Out of stock' };
        item.qty -= 1;
        if (item.qty <= 0) state.items.splice(idx, 1);
    }

    const effect = item.effect || {};
    const effectDesc = [
        effect.heal && `+${effect.heal} HP`,
        effect.willpower && `+${effect.willpower} Willpower`,
        effect.cure && `Cured ${effect.cure}`,
        effect.buff && `Applied ${effect.buff}`,
    ].filter(Boolean).join(', ') || 'Used item';

    const beat = `Used ${item.name} on ${targetName} (${effectDesc}).`;
    state.pendingPlayerActions = [...(state.pendingPlayerActions || []), beat].slice(-5);

    return { state, ok: true, itemName: item.name, effect, beat };
}

export function adjustCurrency(prevState, currencyName = 'gold', delta = 0) {
    const state = deepClone(prevState || createEmptyEconomy());
    const cur = Number(state.currency?.[currencyName] || 0);
    state.currency[currencyName] = Math.max(0, Math.round(cur + Number(delta || 0)));
    return state;
}

export function registerShop(prevState, shopDef) {
    const state = deepClone(prevState || createEmptyEconomy());
    const id = String(shopDef?.id || slugId(shopDef?.name || 'shop'));
    state.shops[id] = {
        id,
        name: String(shopDef?.name || 'Merchant'),
        currency: shopDef?.currency || 'gold',
        markup: Number(shopDef?.markup) || 1.0,
        sellRatio: Number(shopDef?.sellRatio) || 0.5,
        stock: Array.isArray(shopDef?.stock) ? deepClone(shopDef.stock) : [],
    };
    return state;
}

export function buyItem(prevState, shopId, itemId, qty = 1) {
    const state = deepClone(prevState || createEmptyEconomy());
    const shop = state.shops?.[shopId];
    if (!shop) return { state, ok: false, error: 'Shop not found' };
    const stockItem = shop.stock.find(i => i.id === itemId);
    const n = Math.max(1, Number(qty) || 1);
    if (!stockItem || (stockItem.qty !== undefined && stockItem.qty < n)) {
        return { state, ok: false, error: 'Insufficient shop stock' };
    }
    const cost = Math.ceil((Number(stockItem.value) || 1) * shop.markup) * n;
    const curFunds = Number(state.currency?.[shop.currency] || 0);
    if (curFunds < cost) {
        return { state, ok: false, error: `Insufficient ${shop.currency} (need ${cost}, have ${curFunds})` };
    }
    state.currency[shop.currency] = curFunds - cost;
    if (stockItem.qty !== undefined) stockItem.qty -= n;
    const next = addItem(state, { ...stockItem, qty: n, equipped: false });
    return { state: next, ok: true, cost };
}

export function sellItem(prevState, shopId, itemId, qty = 1) {
    const state = deepClone(prevState || createEmptyEconomy());
    const shop = state.shops?.[shopId];
    if (!shop) return { state, ok: false, error: 'Shop not found' };
    const invItem = state.items.find(i => i.id === itemId);
    const n = Math.max(1, Number(qty) || 1);
    if (!invItem || invItem.qty < n) {
        return { state, ok: false, error: 'Not enough items to sell' };
    }
    const payout = Math.floor((Number(invItem.value) || 0) * shop.sellRatio) * n;
    const removed = removeItem(state, itemId, n);
    const next = adjustCurrency(removed, shop.currency, payout);
    return { state: next, ok: true, payout };
}
