/**
 * AI Combat Architect & Tactical Turn Agent.
 * Uses sendLlmRequest from src/host/st.js with clean deterministic fallbacks.
 */

import { sendLlmRequest } from './st.js';
import { chooseLocalAiAction } from '../core/combat/combat-engine.js';
import { TERRAIN_THEMES } from '../core/combat/procedural-terrain.js';

function parseJsonSafe(raw) {
    if (!raw || typeof raw !== 'string') return null;
    const cleaned = raw.trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/i, '').trim();
    try {
        return JSON.parse(cleaned);
    } catch {
        const match = cleaned.match(/\{[\s\S]*\}/);
        if (match) {
            try { return JSON.parse(match[0]); } catch { return null; }
        }
        return null;
    }
}

function inferThemeFromLocation(location = '', recentText = '') {
    const text = `${location} ${recentText}`.toLowerCase();
    if (/forest|wood|grove|jungle|glade/.test(text)) return 'forest';
    if (/cave|cavern|grotto|mine|tunnel/.test(text)) return 'cave';
    if (/city|street|alley|plaza|town|market/.test(text)) return 'city';
    if (/tavern|inn|hall|room|chamber|manor|house/.test(text)) return 'interior';
    if (/plain|field|road|meadow|steppe|desert/.test(text)) return 'plain';
    return 'dungeon';
}

function buildFallbackEncounter({ location = '', recentText = '', mode = 'tactical' } = {}) {
    const terrainTheme = inferThemeFromLocation(location, recentText);
    return {
        source: 'fallback',
        mode: mode === 'traditional' ? 'traditional' : 'tactical',
        terrainTheme,
        enemies: [
            {
                id: 'enemy_1',
                name: 'Raider Vanguard',
                side: 'enemy',
                hp: 20,
                maxHp: 20,
                willpower: 14,
                maxWillpower: 14,
                ac: 13,
                atkBonus: 4,
                damage: '1d8+2',
                range: 1,
                move: 5,
            },
            {
                id: 'enemy_2',
                name: 'Skirmisher Scout',
                side: 'enemy',
                hp: 15,
                maxHp: 15,
                willpower: 12,
                maxWillpower: 12,
                ac: 12,
                atkBonus: 3,
                damage: '1d6+1',
                range: 4,
                move: 6,
            },
        ],
    };
}

/**
 * Generates a scene-aware enemy roster and terrainTheme via LLM, with deterministic fallback.
 */
export async function architectEncounterWithAi({
    recentText = '',
    partySummary = '',
    location = '',
    mode = 'tactical',
    knownClasses = [],
    knownRaces = [],
    knownForms = [],
    profileId = '',
    maxTokens = 800,
} = {}) {
    const clsHint = Array.isArray(knownClasses) && knownClasses.length ? `Known Classes: ${knownClasses.slice(0, 12).join(', ')}` : '';
    const raceHint = Array.isArray(knownRaces) && knownRaces.length ? `Known World Races: ${knownRaces.slice(0, 12).join(', ')}` : '';
    const formHint = Array.isArray(knownForms) && knownForms.length ? `Known Forms: ${knownForms.slice(0, 10).join(', ')}` : '';
    const messages = [
        {
            role: 'system',
            content: [
                'You are the GameFramework Encounter Architect. Return ONLY valid JSON (no markdown).',
                `Valid terrainTheme values: ${TERRAIN_THEMES.join(', ')}.`,
                'JSON shape: { "terrainTheme": "dungeon", "enemies": [{ "id": "enemy_1", "name": "...", "side": "enemy", "hp": 22, "maxHp": 22, "willpower": 15, "maxWillpower": 15, "ac": 13, "atkBonus": 4, "damage": "1d8+2", "range": 1, "move": 5, "isBoss": false }] }',
            ].join('\n'),
        },
        {
            role: 'user',
            content: [
                location ? `Location: ${location}` : '',
                partySummary ? `Party: ${partySummary}` : '',
                clsHint,
                raceHint,
                formHint,
                recentText ? `Recent Scene:\n${String(recentText).slice(-1200)}` : '',
                `Mode: ${mode}`,
            ].filter(Boolean).join('\n\n'),
        },
    ];

    try {
        const raw = await sendLlmRequest({ profileId, messages, maxTokens });
        const parsed = parseJsonSafe(raw);
        if (parsed && Array.isArray(parsed.enemies) && parsed.enemies.length) {
            const terrainTheme = TERRAIN_THEMES.includes(parsed.terrainTheme)
                ? parsed.terrainTheme
                : inferThemeFromLocation(location, recentText);
            return {
                source: 'llm',
                mode: mode === 'traditional' ? 'traditional' : 'tactical',
                terrainTheme,
                enemies: parsed.enemies.slice(0, 6).map((e, i) => ({
                    id: String(e.id || `enemy_${i + 1}`),
                    name: String(e.name || `Enemy ${i + 1}`),
                    side: 'enemy',
                    hp: Math.max(1, Number(e.hp ?? e.maxHp ?? 18)),
                    maxHp: Math.max(1, Number(e.maxHp ?? e.hp ?? 18)),
                    willpower: Math.max(1, Number(e.willpower ?? e.maxWillpower ?? 14)),
                    maxWillpower: Math.max(1, Number(e.maxWillpower ?? e.willpower ?? 14)),
                    ac: Number(e.ac ?? 12),
                    atkBonus: Number(e.atkBonus ?? 3),
                    damage: String(e.damage || '1d6+2'),
                    range: Math.max(1, Number(e.range || 1)),
                    move: Math.max(1, Number(e.move || 5)),
                    isBoss: Boolean(e.isBoss),
                    legendaryResistances: Number(e.legendaryResistances || 0),
                })),
            };
        }
    } catch {
        // Fall through to deterministic fallback
    }

    return buildFallbackEncounter({ location, recentText, mode });
}

/**
 * Chooses a tactical AI turn via LLM JSON, falling back to chooseLocalAiAction on error or invalid choice.
 */
export async function chooseAiTurnWithAgent({
    board,
    unitId,
    profileId = '',
    maxTokens = 300,
} = {}) {
    const fallback = chooseLocalAiAction(board, unitId);
    if (!board || !unitId || !fallback) return fallback;

    const actor = board.units.find(u => u.id === unitId && !u.defeated);
    if (!actor) return null;

    const summary = {
        round: board.round,
        mode: board.mode,
        actor: { id: actor.id, name: actor.name, hp: actor.hp, x: actor.x, y: actor.y, range: actor.range, move: actor.move, skillIds: actor.skillIds },
        units: board.units.filter(u => !u.defeated).map(u => ({
            id: u.id, name: u.name, side: u.side, hp: u.hp, maxHp: u.maxHp, x: u.x, y: u.y,
        })),
    };

    const messages = [
        {
            role: 'system',
            content: 'You are a tactical combat AI. Return ONLY JSON for one action: { "type": "attack|multiattack|move|skill|defend", "targetId": "...", "skillId": null, "targetCell": { "x": 0, "y": 0 } }',
        },
        {
            role: 'user',
            content: JSON.stringify(summary),
        },
    ];

    try {
        const raw = await sendLlmRequest({ profileId, messages, maxTokens });
        const parsed = parseJsonSafe(raw);
        if (parsed && ['attack', 'multiattack', 'move', 'skill', 'defend'].includes(parsed.type)) {
            return {
                actorId: actor.id,
                type: parsed.type,
                targetId: parsed.targetId || fallback.targetId,
                skillId: parsed.skillId || null,
                targetCell: parsed.targetCell || fallback.targetCell,
            };
        }
    } catch {
        // Fall through to deterministic local AI
    }

    return fallback;
}
