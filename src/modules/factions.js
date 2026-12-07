/**
 * Structured Faction, Reputation (-100..+100) & Heat (0..100) Tracker.
 * Auto-derives disposition tiers and feeds World Progression & NPC dispositions.
 * Pure JS — zero DOM/SillyTavern dependencies.
 */

import { deepClone, clampNumber } from '../core/store/json-patch.js';

function slug(s) {
    return String(s || 'faction').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '') || 'faction';
}

export function deriveDisposition(reputation = 0) {
    if (reputation <= -50) return 'Hostile';
    if (reputation <= -15) return 'Wary';
    if (reputation < 20) return 'Neutral';
    if (reputation < 60) return 'Friendly';
    return 'Allied';
}

export const factionsModule = {
    id: 'factions',
    label: 'Factions & Reputation',

    empty() {
        return {
            factions: {},
        };
    },

    apply(prevState, delta) {
        const state = deepClone(prevState || this.empty());
        const applied = [];
        const notes = [];
        if (!delta || typeof delta !== 'object') return { state, applied, notes };

        for (const item of delta.upsert || []) {
            const name = String(item?.name || '').trim();
            if (!name) continue;
            const id = item.id || slug(name);
            const existing = state.factions[id] || {
                id,
                name,
                reputation: 0,
                heat: 0,
                disposition: 'Neutral',
                territory: '',
                goals: '',
                rumors: [],
            };

            if (typeof item.reputationDelta === 'number') {
                existing.reputation = clampNumber(existing.reputation + item.reputationDelta, -100, 100);
            } else if (typeof item.reputation === 'number') {
                existing.reputation = clampNumber(item.reputation, -100, 100);
            }
            if (typeof item.heatDelta === 'number') {
                existing.heat = clampNumber(existing.heat + item.heatDelta, 0, 100);
            } else if (typeof item.heat === 'number') {
                existing.heat = clampNumber(item.heat, 0, 100);
            }
            existing.disposition = deriveDisposition(existing.reputation);
            if (typeof item.territory === 'string' && item.territory.trim()) existing.territory = item.territory.trim();
            if (typeof item.goals === 'string' && item.goals.trim()) existing.goals = item.goals.trim();
            if (Array.isArray(item.rumorsAdd)) {
                existing.rumors = [...new Set([...existing.rumors, ...item.rumorsAdd.map(String)])].slice(-4);
            }

            state.factions[id] = existing;
            applied.push(`${existing.name} (${existing.disposition}, Rep ${existing.reputation}, Heat ${existing.heat})`);
        }

        return { state, applied, notes };
    },

    projectForPrompt(state) {
        const list = Object.values(state?.factions || {});
        if (!list.length) return null;
        const lines = list.map(f =>
            `- ${f.name}: ${f.disposition} (Rep ${f.reputation}, Heat ${f.heat})${f.territory ? ` | Territory: ${f.territory}` : ''}${f.goals ? ` | Goal: ${f.goals}` : ''}`
        );
        const compact = list.map(f => `- ${f.name}: ${f.disposition} (${f.reputation}, Heat ${f.heat})`);
        return {
            fullText: `<Factions>\n${lines.join('\n')}\n</Factions>`,
            compactText: `<Factions>\n${compact.join('\n')}\n</Factions>`,
        };
    },
};
