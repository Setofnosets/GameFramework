/**
 * Adventure Companion (OOC GM / State Editor Sidecar) Protocol.
 * Gives the Companion read access to live JSON state and structured 1-click deterministic actions.
 * Pure JS — zero DOM/SillyTavern dependencies.
 */

import { parseClerkResponse } from './clerk-protocol.js';

export function buildCompanionMessages({ question, state = {}, history = [] }) {
    const sys = [
        'You are the GameFramework Adventure Companion (an OOC GM assistant and state editor).',
        'Answer the user\'s question about continuity, rules, NPCs, quests, or state concisely.',
        'If the user asks to modify game state, include deterministic actions in "actions".',
        'Output ONLY valid JSON: { "reply": "helpful OOC answer", "actions": [{ "type": "editWorld|addItem|adjustCurrency|adjustFaction|createNpc", "label": "Short button label", "payload": {} }] }',
    ].join('\n');

    const snapshot = {
        world: state.world,
        npcs: Object.values(state.npcs?.records || {}).map(n => ({ name: n.name, role: n.role, agenda: n.agenda })),
        factions: Object.values(state.factions?.factions || {}),
        rpgPc: state.rpgSheet?.pc,
        currency: state.economy?.currency,
        activeSite: state.maps?.activeSiteId ? state.maps.sites?.[state.maps.activeSiteId]?.name : null,
    };

    const msgs = [
        { role: 'system', content: sys },
        { role: 'system', content: `LIVE STATE SNAPSHOT:\n${JSON.stringify(snapshot).slice(0, 3500)}` },
    ];

    for (const h of (history || []).slice(-6)) {
        msgs.push({ role: h.role === 'user' ? 'user' : 'assistant', content: String(h.text || '') });
    }
    msgs.push({ role: 'user', content: String(question || '') });
    return msgs;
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
