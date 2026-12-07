/**
 * Clock-Driven World Progression module:
 * - Fires when [TIME] advances past intervalHours (default 24h)
 * - Consumes Factions + World Locations/Threads + elapsed hours
 * - Stores timestamped prose World Reports and projects active reports into Dynamic Zone
 * Pure JS — zero DOM/SillyTavern dependencies.
 */

import { deepClone } from '../core/store/json-patch.js';
import { diffTimeHours } from '../core/time/clock.js';
import { parseClerkResponse } from './clerk-protocol.js';

export function shouldRunWorldProgression(wpState, currentWorldTime, intervalHours = 24) {
    if (!currentWorldTime) return { due: false, elapsedHours: 0 };
    const last = wpState?.lastTickTime;
    if (!last) return { due: false, elapsedHours: 0, needsAnchor: true };
    const elapsed = diffTimeHours(last, currentWorldTime);
    if (elapsed === null || elapsed < Math.max(1, Number(intervalHours) || 24)) {
        return { due: false, elapsedHours: elapsed || 0 };
    }
    return { due: true, elapsedHours: Math.round(elapsed) };
}

export function buildWorldProgressionMessages({ world = {}, factions = {}, wpState = {}, elapsedHours = 24 }) {
    const sys = [
        'You are the GameFramework World Progression Simulator.',
        `Simulate ${elapsedHours} in-world hours of off-screen faction and location developments.`,
        'Output ONLY valid JSON: { "summary": "2-4 sentence macro prose report of off-screen developments", "impacts": ["concise bullet 1", "concise bullet 2"] }',
    ].join('\n');

    const user = JSON.stringify({
        time: world.time,
        location: world.location,
        threads: world.threads || [],
        factions: Object.values(factions.factions || {}),
        recentReports: (wpState.reports || []).slice(-2).map(r => r.summary),
    });

    return [
        { role: 'system', content: sys },
        { role: 'user', content: user },
    ];
}

export function parseWorldProgressionResponse(raw) {
    const parsed = parseClerkResponse(raw);
    if (!parsed.ok) return { ok: false, error: parsed.parseError };
    const summary = String(parsed.updates.summary || '').trim();
    if (!summary) return { ok: false, error: 'Missing summary in World Progression response' };
    return {
        ok: true,
        summary,
        impacts: Array.isArray(parsed.updates.impacts) ? parsed.updates.impacts.map(String) : [],
    };
}

export const worldProgressionModule = {
    id: 'worldProgression',
    label: 'Clock-Driven World Progression',

    empty() {
        return {
            lastTickTime: '',
            reports: [],
        };
    },

    apply(prevState, delta) {
        const state = deepClone(prevState || this.empty());
        const applied = [];
        const notes = [];
        if (!delta || typeof delta !== 'object') return { state, applied, notes };

        if (delta.anchorTime) {
            state.lastTickTime = String(delta.anchorTime);
            applied.push(`Anchored clock at ${state.lastTickTime}`);
        }
        if (delta.addReport && delta.addReport.summary) {
            state.reports.push({
                id: `wp_${Date.now()}_${state.reports.length}`,
                time: String(delta.addReport.time || ''),
                elapsedHours: Number(delta.addReport.elapsedHours) || 24,
                summary: String(delta.addReport.summary),
                impacts: Array.isArray(delta.addReport.impacts) ? delta.addReport.impacts.map(String) : [],
            });
            state.reports = state.reports.slice(-8);
            if (delta.addReport.time) state.lastTickTime = String(delta.addReport.time);
            applied.push(`World Report (${delta.addReport.elapsedHours || 24}h)`);
        }

        return { state, applied, notes };
    },

    projectForPrompt(state) {
        const recent = (state?.reports || []).slice(-2);
        if (!recent.length) return null;
        const lines = recent.map(r => `- [${r.time || 'Recent'} (+${r.elapsedHours}h)]: ${r.summary}`);
        return {
            fullText: `<World_Progression>\n${lines.join('\n')}\n</World_Progression>`,
            compactText: `<World_Progression>${recent[recent.length - 1].summary}</World_Progression>`,
        };
    },
};
