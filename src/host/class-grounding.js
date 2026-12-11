/**
 * Grounding for class-system compilers (host side): Campaign Records from this chat plus, when
 * enabled, selected SillyTavern character cards.
 */

import { getContext, listCharacterCards, hydrateCharacterCard } from './st.js';
import { buildCampaignGrounding, formatCharacterCardsForCompiler } from '../core/class-system/grounding.js';

const hydratedCache = new Map(); // avatar -> full card (session cache)

function activeCardAvatar() {
    try {
        const ctx = getContext();
        if (ctx?.groupId) return '';
        const char = ctx?.characters?.[ctx?.characterId];
        return typeof char?.avatar === 'string' ? char.avatar : '';
    } catch {
        return '';
    }
}

/** Cards the user can pick in the Codex / Settings, with a stable key (avatar file). */
export function listSelectableCharacterCards() {
    const active = activeCardAvatar();
    return listCharacterCards()
        .filter(c => c.avatar && c.avatar !== 'none')
        .map(c => ({ key: c.avatar, name: c.name, active: c.avatar === active }));
}

/**
 * Loads the selected cards (or the active chat's card when nothing is selected), hydrating
 * lazy-loaded ones on demand.
 */
export async function loadSelectedCharacterCards(filter = []) {
    const keys = Array.isArray(filter) && filter.length ? filter : [activeCardAvatar()].filter(Boolean);
    if (!keys.length) return [];
    const byAvatar = new Map(listCharacterCards().map(c => [c.avatar, c]));
    const out = [];
    for (const key of keys.slice(0, 6)) {
        const base = byAvatar.get(key);
        if (!base) continue;
        if (!base.shallow) {
            out.push(base);
            continue;
        }
        if (!hydratedCache.has(key)) hydratedCache.set(key, await hydrateCharacterCard(key));
        const full = hydratedCache.get(key);
        if (full) out.push(full);
    }
    return out;
}

/**
 * @param {object} p
 * @param {object} p.store
 * @param {object} p.cfg
 * @param {string} p.targetName
 * @param {string[]} [p.ownerNames]
 * @param {boolean} [p.includePlayer]
 * @returns {Promise<{ text: string, sources: string[] }>}
 */
export async function buildCompilerGrounding({ store, cfg, targetName, ownerNames = [], includePlayer = false }) {
    const parts = [];
    const sources = [];
    if (cfg.classSystem?.campaignRecords !== false) {
        try {
            const rec = buildCampaignGrounding({
                targetName,
                ownerNames,
                includePlayer,
                rpgState: store.getState('rpgSheet') || {},
                npcRecords: store.getState('npcs')?.records || {},
            });
            if (rec.text) {
                parts.push(rec.text);
                sources.push(...rec.sources);
            }
        } catch (err) {
            console.warn('[GameFramework] Campaign Records grounding failed:', err);
        }
    }
    if (cfg.classSystem?.injectCharacterCards) {
        try {
            const cards = await loadSelectedCharacterCards(cfg.classSystem?.characterCardFilter || []);
            const fmt = formatCharacterCardsForCompiler(cards);
            if (fmt.text) {
                parts.push(fmt.text);
                sources.push(...fmt.used.map(n => `Card: ${n}`));
            }
        } catch (err) {
            console.warn('[GameFramework] Character card grounding failed:', err);
        }
    }
    return { text: parts.join('\n\n'), sources };
}
