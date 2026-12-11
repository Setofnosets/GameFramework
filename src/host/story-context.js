/**
 * Gathers the current story (main card, story setup, world state, recent messages, factions, NPCs)
 * for Fit-into-Story adapters. See core/prompt/story-context.js for the formatting.
 */

import { getContext } from './st.js';
import { formatStoryContext } from '../core/prompt/story-context.js';

function stripThink(text) {
    return String(text || '').replace(/<think(?:ing)?>[\s\S]*?<\/think(?:ing)?>/gi, '').replace(/<[^>]+>/g, '').trim();
}

/** Returns the formatted story context text. `exclude` = the name of the character being fitted. */
export function gatherStoryContext(runtime, { exclude = '', maxChars = 5000 } = {}) {
    let ctx = null;
    try { ctx = getContext(); } catch { ctx = null; }
    const char = ctx?.characters?.[ctx?.characterId] || null;
    const data = char?.data || {};
    const mainCard = char ? {
        name: char.name || data.name || '',
        description: String(char.description || data.description || '').replace(/\{\{char\}\}/gi, char.name || ''),
        scenario: String(char.scenario || data.scenario || '').replace(/\{\{char\}\}/gi, char.name || ''),
    } : null;
    const recent = (Array.isArray(ctx?.chat) ? ctx.chat : [])
        .filter(m => m && !m.is_system)
        .slice(-6)
        .map(m => ({ name: m.is_user ? (m.name || 'User') : (m.name || 'Narrator'), text: stripThink(m.mes) }));
    const cfg = runtime?.getConfig?.() || {};
    const store = runtime?.store;
    return formatStoryContext({
        storyConfig: cfg.writingCraft?.storyConfig || null,
        mainCard,
        world: store?.getState?.('world') || null,
        recent,
        factions: Object.values(store?.getState?.('factions')?.factions || {})
            .map(f => ({ name: f.name, description: f.description || f.summary || '' })),
        knownNpcs: Object.values(store?.getState?.('npcs')?.records || {})
            .map(r => ({ name: r.name, role: r.role, whereToFind: r.whereToFind })),
        exclude,
        maxChars,
    });
}
