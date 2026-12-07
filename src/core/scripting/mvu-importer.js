/**
 * MVU Card Detector & Native Importer.
 * Detects MVU_Game_Maker / mvu-helper character cards and converts them into
 * zero-dependency native GameFramework Tier 1 Declarative Scripts + HUD Layouts.
 * Pure JS — zero DOM/SillyTavern dependencies.
 */

import { normalizeScriptDef } from './script-schema.js';

const MVU_PATTERNS = [
    /<UpdateVariable>/i,
    /<JSONPatch>/i,
    /\bstat_data\b/i,
    /\bMvuHelper\b/i,
    /<gametxt>/i,
];

export function detectMvuCard(cardData = {}) {
    const corpus = [
        cardData.description,
        cardData.first_mes,
        cardData.data?.description,
        cardData.data?.first_mes,
        ...(cardData.data?.character_book?.entries || []).map(e => `${e.comment || ''} ${e.content || ''}`),
    ].filter(Boolean).join('\n');

    const matches = MVU_PATTERNS.filter(re => re.test(corpus)).map(re => re.source);
    return {
        isMvu: matches.length > 0,
        signals: matches,
    };
}

function extractEmbeddedStatData(corpus) {
    const match = corpus.match(/stat_data\s*[:=]\s*(\{[\s\S]{2,2000}?\})/i);
    if (!match) return null;
    try {
        const parsed = JSON.parse(match[1]);
        return parsed && typeof parsed === 'object' ? parsed : null;
    } catch {
        return null;
    }
}

export function importMvuCardToScript(cardData = {}) {
    const name = String(cardData.name || cardData.data?.name || 'MVU Card').trim();
    const corpus = [
        cardData.description,
        cardData.first_mes,
        cardData.data?.description,
        cardData.data?.first_mes,
        ...(cardData.data?.character_book?.entries || []).map(e => e.content || ''),
    ].filter(Boolean).join('\n');

    const extracted = extractEmbeddedStatData(corpus) || {
        hp: 100,
        maxHp: 100,
        affection: 20,
        gold: 50,
        stage: 'Introduction',
    };

    const schema = {};
    const widgets = [];
    for (const [k, v] of Object.entries(extracted)) {
        if (typeof v === 'number') {
            const isMeter = /hp|mp|stamina|affection|trust|energy|sanity/i.test(k);
            schema[k] = { type: isMeter ? 'meter' : 'number', default: v, min: 0, max: Math.max(100, v) };
            widgets.push({ type: isMeter ? 'meter' : 'stat', label: k, path: k, max: Math.max(100, v) });
        } else if (Array.isArray(v)) {
            schema[k] = { type: 'list', default: v };
            widgets.push({ type: 'list', label: k, path: k });
        } else if (typeof v === 'boolean') {
            schema[k] = { type: 'boolean', default: v };
            widgets.push({ type: 'badge', label: k, path: k });
        } else if (typeof v === 'string') {
            schema[k] = { type: 'string', default: v };
            widgets.push({ type: 'text', label: k, path: k });
        }
    }

    return normalizeScriptDef({
        name: `${name} (MVU Imported)`,
        icon: '🎮',
        language: 'declarative',
        scope: 'character',
        boundCharacters: [name],
        commandPrefix: `!${name.toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 10) || 'mvu'}`,
        schema,
        formulas: {},
        eventPacks: [
            {
                id: 'milestone_high_affection',
                name: 'High Affection Milestone',
                once: true,
                when: [{ path: 'affection', op: '>=', value: 60 }],
                then: { injectEvent: `${name} has grown deeply devoted to the player.` },
            },
        ],
        hudLayout: {
            title: `${name} Status`,
            tabs: [{ id: 'status', label: 'Status', widgets }],
        },
        gmPrompt: `This character uses a native GameFramework state schema imported from an MVU card. Respect <Script_State> values strictly.`,
    });
}
