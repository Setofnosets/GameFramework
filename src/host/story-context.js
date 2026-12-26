/**
 * Gathers the current story (main card, story setup, world state, recent messages, factions, NPCs)
 * for Fit-into-Story adapters. See core/prompt/story-context.js for the formatting.
 */

import { getContext } from './st.js';
import { formatStoryContext } from '../core/prompt/story-context.js';

function stripThink(text) {
    return String(text || '').replace(/<think(?:ing)?>[\s\S]*?<\/think(?:ing)?>/gi, '').replace(/<[^>]+>/g, '').trim();
}

function fillMacros(text, charName = '', userName = '') {
    return String(text || '')
        .replace(/\{\{char\}\}/gi, charName || '')
        .replace(/\{\{user\}\}/gi, userName || 'the player');
}

/** The Writing Craft story setup, or `null` while that module is off: its fields may then be left over from another card. */
export function activeStoryConfig(cfg) {
    return cfg?.modules?.writingCraft && cfg.writingCraft?.enabled ? cfg.writingCraft.storyConfig || null : null;
}

/**
 * Returns the formatted story context text. `exclude` = the name of the character being fitted.
 * `detailed` adds the main card's personality and first message and reads more of the chat
 * (for the Character Creator, where the card's greeting often says who the player is).
 * `recentCount: 0` leaves the chat out.
 */
export function gatherStoryContext(runtime, { exclude = '', maxChars = 5000, detailed = false, recentCount = 6 } = {}) {
    let ctx = null;
    try { ctx = getContext(); } catch { ctx = null; }
    const char = ctx?.characters?.[ctx?.characterId] || null;
    const data = char?.data || {};
    const mainCard = char ? {
        name: char.name || data.name || '',
        description: String(char.description || data.description || '').replace(/\{\{char\}\}/gi, char.name || ''),
        scenario: String(char.scenario || data.scenario || '').replace(/\{\{char\}\}/gi, char.name || ''),
        ...(detailed ? {
            personality: fillMacros(char.personality || data.personality, char.name, ctx?.name1),
            firstMessage: stripThink(fillMacros(char.first_mes || data.first_mes, char.name, ctx?.name1)),
        } : {}),
    } : null;
    const recent = (Array.isArray(ctx?.chat) ? ctx.chat : [])
        .filter(m => m && !m.is_system)
        .slice(recentCount > 0 ? -recentCount : Infinity)
        .map(m => ({ name: m.is_user ? (m.name || 'User') : (m.name || 'Narrator'), text: stripThink(m.mes) }));
    const cfg = runtime?.getConfig?.() || {};
    const store = runtime?.store;
    return formatStoryContext({
        storyConfig: activeStoryConfig(cfg),
        mainCard,
        world: store?.getState?.('world') || null,
        recent,
        factions: Object.values(store?.getState?.('factions')?.factions || {})
            .map(f => ({ name: f.name, description: f.description || f.summary || '' })),
        knownNpcs: Object.values(store?.getState?.('npcs')?.records || {})
            .map(r => ({ name: r.name, role: r.role, whereToFind: r.whereToFind })),
        exclude,
        maxChars,
        recentCount,
        recentClip: detailed ? 700 : 450,
    });
}
