/**
 * AI Combat Architect & Tactical Turn Agent.
 * Uses sendLlmRequest from src/host/st.js with clean deterministic fallbacks.
 */

import { sendLlmRequest } from './st.js';
import { chooseLocalAiAction } from '../core/combat/combat-engine.js';
import { listLegalActions } from '../core/combat/ai-options.js';
import { TERRAIN_THEMES } from '../core/combat/procedural-terrain.js';
import { extractJsonObject } from '../core/prompt/json-extract.js';

function parseJsonSafe(raw) {
    if (!raw || typeof raw !== 'string') return null;
    return extractJsonObject(raw).value;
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
                'JSON shape: { "terrainTheme": "dungeon", "enemies": [{ "id": "enemy_1", "name": "...", "tier": "minion|soldier|elite|boss", "hp": 22, "maxHp": 22, "willpower": 15, "ac": 13, "atkBonus": 4, "damage": "1d8+2", "damageType": "slashing", "range": 1, "move": 5, "isBoss": false, "skills": [{ "name": "Title Case", "effect": "short mechanical effect with dice, range in cells and uses, e.g. Ranged spell attack, 6 cells: 2d8 fire damage. 1/encounter" }], "resistances": [], "immunities": [], "vulnerabilities": [] }] }',
                'Build 1-6 enemies that fit the scene and are a fair fight for the party described (a boss only when the story has one). Range and movement are in 5 ft grid cells.',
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
                    tier: e.tier ? String(e.tier) : undefined,
                    damageType: e.damageType ? String(e.damageType) : undefined,
                    skills: Array.isArray(e.skills) ? e.skills.slice(0, 4) : [],
                    resistances: Array.isArray(e.resistances) ? e.resistances : [],
                    immunities: Array.isArray(e.immunities) ? e.immunities : [],
                    vulnerabilities: Array.isArray(e.vulnerabilities) ? e.vulnerabilities : [],
                    row: e.row,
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

    const options = listLegalActions(board, unitId);
    if (!options.length) return fallback;
    const summary = {
        round: board.round,
        mode: board.mode,
        actor: {
            id: actor.id, name: actor.name, hp: actor.hp, maxHp: actor.maxHp, x: actor.x, y: actor.y,
            statuses: (actor.statuses || []).map(s => (typeof s === 'string' ? s : s?.name)).filter(Boolean),
            turnLeft: actor.budget || null,
        },
        units: board.units.filter(u => !u.defeated).map(u => ({
            id: u.id, name: u.name, side: u.side, hp: u.hp, maxHp: u.maxHp, x: u.x, y: u.y,
        })),
        telegraph: board.bossTelegraph ? { by: board.bossTelegraph.bossName, cells: board.bossTelegraph.cells } : null,
        options: options.map((o, i) => `${i}: ${o.label}`),
    };

    const messages = [
        {
            role: 'system',
            content: [
                `You control ${actor.name} (${actor.side}) in a turn-based fight. Pick ONE of the numbered options; every option is legal right now.`,
                'Fight smart: finish off weak foes, heal or stabilize allies who are dying, use strong skills while they last, and step out of telegraphed areas.',
                'Return ONLY JSON: { "option": <number> }',
            ].join('\n'),
        },
        {
            role: 'user',
            content: JSON.stringify(summary),
        },
    ];

    try {
        const raw = await sendLlmRequest({ profileId, messages, maxTokens });
        const parsed = parseJsonSafe(raw);
        const idx = Number(parsed?.option ?? parsed?.index);
        if (Number.isInteger(idx) && options[idx]) return options[idx].action;
        // Older agents answered with a raw action; accept it only if it matches a legal option.
        if (parsed?.type) {
            const match = options.find(o => o.action.type === parsed.type
                && (!parsed.targetId || o.action.targetId === parsed.targetId)
                && (!parsed.skillId || o.action.skillId === parsed.skillId));
            if (match) return match.action;
        }
    } catch {
        // Fall through to deterministic local AI
    }

    return fallback;
}
