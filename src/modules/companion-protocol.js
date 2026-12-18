/**
 * Adventure Companion (OOC GM / State Editor Sidecar) Protocol.
 * Gives the Companion read access to live JSON state, the recent story, and structured
 * 1-click deterministic actions.
 * Pure JS — zero DOM/SillyTavern dependencies.
 */

import { parseClerkResponse } from './clerk-protocol.js';
import { isPlaceholderClassName } from '../core/class-system/engine.js';

const SNAPSHOT_BUDGET = 7000;
const STORY_BUDGET = 6000;

const names = (list, max = 12) => (Array.isArray(list) ? list : [])
    .map(x => (typeof x === 'string' ? x : x?.name))
    .filter(Boolean)
    .slice(0, max);

const classLabel = (name) => {
    const n = String(name || '').trim();
    return isPlaceholderClassName(n) ? 'none (classless)' : n;
};

/** The player character as the Companion should see it: class from the class system when it runs. */
function pcView(state) {
    const pc = state.rpgSheet?.pc || null;
    const cs = state.classSystem?.state || null;
    if (!pc && !cs) return null;
    const view = {
        name: pc?.name,
        species: cs?.raceName || pc?.species,
        className: classLabel(cs ? cs.activeClassName : pc?.className),
        level: pc?.level,
        hp: pc ? `${pc.hp ?? '?'}/${pc.maxHp ?? '?'}` : undefined,
        willpower: pc?.maxWillpower ? `${pc.willpower ?? '?'}/${pc.maxWillpower}` : undefined,
        traits: names(pc?.traits),
        abilities: names(pc?.abilities, 16),
        statuses: names(pc?.statuses),
    };
    if (cs) {
        view.classMastery = `${cs.mastery || 0}/100 (${cs.tier || 'novice'})`;
        const past = Object.values(cs.history || {}).filter(h => h && h.classId !== cs.activeClassId).map(h => h.name);
        if (past.length) view.pastClasses = past;
        if (cs.ambition?.targetName) view.classAmbition = cs.ambition.targetName;
        const options = ['promotions', 'hybrids', 'discoverables']
            .flatMap(k => (cs.roster?.[k] || []).map(o => `${o.name} [${o.status || 'available'}]`));
        if (options.length) view.classOptions = options.slice(0, 10);
        const comps = Object.values(cs.companions || {}).filter(Boolean);
        if (comps.length) view.companionClasses = comps.slice(0, 8).map(c => `${c.name}: ${classLabel(c.activeClassName)}`);
    }
    for (const k of Object.keys(view)) {
        if (view[k] === undefined || view[k] === '' || (Array.isArray(view[k]) && !view[k].length)) delete view[k];
    }
    return view;
}

/** Adds sections in priority order; a section that does not fit is shortened, never the whole snapshot cut mid-JSON. */
function buildSnapshotText(sections, budget = SNAPSHOT_BUDGET) {
    const out = [];
    let left = budget;
    for (const [label, value] of sections) {
        if (value === undefined || value === null) continue;
        if (Array.isArray(value) && !value.length) continue;
        let text = typeof value === 'string' ? value : JSON.stringify(value);
        if (!text || text === '{}' || left <= 80) continue;
        if (text.length > left - label.length - 4) text = `${text.slice(0, Math.max(0, left - label.length - 6))}…`;
        out.push(`${label}: ${text}`);
        left -= text.length + label.length + 3;
    }
    return out.join('\n');
}

export function buildCompanionMessages({ question, state = {}, history = [], recentMessages = [], userName = '' }) {
    const sys = [
        'You are the GameFramework Adventure Companion (an OOC GM assistant and state editor).',
        'Answer the user\'s question about continuity, rules, NPCs, quests, classes, or state concisely.',
        'Base your answer on the LIVE STATE SNAPSHOT and the RECENT STORY. When the story shows something the state has not recorded yet (for example the player chose a class that the sheet still shows as none), say so and offer an action that records it.',
        'If the user asks to modify game state, include deterministic actions in "actions".',
        'Output ONLY valid JSON: { "reply": "helpful OOC answer", "actions": [{ "type": "editWorld|addItem|adjustCurrency|adjustFaction|createNpc|setClass", "label": "Short button label", "payload": {} }] }',
        'setClass payload: { "className": "Class Name" } (sets the player\'s class).',
    ].join('\n');

    const quests = (state.rpgSheet?.quests || [])
        .filter(q => q && q.status !== 'completed' && q.status !== 'failed')
        .slice(0, 8)
        .map(q => ({ title: q.title, giver: q.giver, objectives: q.objectives }));

    const snapshotText = buildSnapshotText([
        ['player', pcView(state)],
        ['quests', quests],
        ['currency', state.economy?.currency],
        ['activeSite', state.maps?.activeSiteId ? state.maps.sites?.[state.maps.activeSiteId]?.name : null],
        ['npcs', Object.values(state.npcs?.records || {}).slice(0, 25).map(n => ({ name: n.name, role: n.role, agenda: n.agenda }))],
        ['factions', Object.values(state.factions?.factions || {}).slice(0, 10).map(f => ({ name: f.name, reputation: f.reputation, goals: f.goals }))],
        ['world', state.world],
    ]);

    const msgs = [
        { role: 'system', content: sys },
        { role: 'system', content: `LIVE STATE SNAPSHOT:\n${snapshotText || '(empty)'}` },
    ];

    const story = formatRecentStory(recentMessages, userName);
    if (story) msgs.push({ role: 'system', content: `RECENT STORY (latest last):\n${story}` });

    for (const h of (history || []).slice(-6)) {
        msgs.push({ role: h.role === 'user' ? 'user' : 'assistant', content: String(h.text || '') });
    }
    msgs.push({ role: 'user', content: String(question || '') });
    return msgs;
}

/** Last chat messages, newest kept first when trimming, printed oldest → newest. */
export function formatRecentStory(recentMessages = [], userName = '', { count = 10, clip = 900, budget = STORY_BUDGET } = {}) {
    const msgs = (Array.isArray(recentMessages) ? recentMessages : [])
        .filter(m => m && !m.is_system && String(m.mes || '').trim())
        .slice(-count);
    const lines = [];
    let left = budget;
    for (let i = msgs.length - 1; i >= 0 && left > 100; i--) {
        const m = msgs[i];
        const who = m.is_user ? (m.name || userName || 'User') : (m.name || 'Narrator');
        const text = String(m.mes || '')
            .replace(/<think(?:ing)?>[\s\S]*?<\/think(?:ing)?>/gi, '')
            .replace(/<!--[\s\S]*?-->/g, '')
            .replace(/<[^>]+>/g, '')
            .trim()
            .slice(0, Math.min(clip, left));
        if (!text) continue;
        lines.unshift(`${who}: ${text}`);
        left -= text.length + who.length + 2;
    }
    return lines.join('\n\n');
}

export function parseCompanionResponse(raw) {
    const parsed = parseClerkResponse(raw);
    if (parsed.ok && typeof parsed.updates.reply === 'string') {
        return {
            ok: true,
            reply: parsed.updates.reply.trim(),
            actions: Array.isArray(parsed.updates.actions) ? parsed.updates.actions.filter(a => a && a.type && a.label) : [],
        };
    }
    // Graceful plain-text fallback
    return {
        ok: true,
        reply: String(raw || '').trim() || '(No response)',
        actions: [],
    };
}
