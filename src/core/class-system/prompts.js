/**
 * Dynamic Schema-Aware Class System Prompts & Offline Lorebook Discovery Miner.
 * Pure JS — zero DOM/SillyTavern dependencies.
 */

import { LEWD_DISCOVERY_RE } from './constants.js';

export function buildClassSystemContext({ classState, codex = {}, config = {}, lorebookHints = '', oocClassesCommand = false }) {
    if (!classState) return { staticText: '', dynamicText: '' };
    const card = codex[classState.activeClassId];
    const staticLines = [
        '<Class_System_Rules>',
        'The player uses a Dynamic Class System (Mastery 0-100 across Novice/Apprentice/Adept/Expert/Mastered).',
        'Strict OOC Identity: Class names, mastery scores, ambitions, and promotion trees are strictly OOC meta-information — NPCs never know them in-character unless visibly manifested.',
        'Dual-Track Mastery: Combat encounters, class-skill usage, and level-ups award automatic code ticks. Meaningful non-combat class deeds, roleplay breakthroughs, training time-skips, and Narrated Combat award narrative mastery (+minor=+5, +moderate=+12, +major=+25).',
        'Organic Discovery Triggers: Surface new promotions, hybrids, or discoverables when encountering mentors, guilds/orders, companion fighting styles, grimoires/relics, rituals, or curses.',
        config.classSystem?.parseInlineAnnotations
            ? 'You may emit inline *(Class mastery progress: Class +minor|moderate|major — reason)*, *(Class mastery: Class. Mastery achieved)*, or *(Class option revealed: Name — Discoverable. Condition: ...)*.'
            : 'Do NOT emit OOC class tags in prose; the external Clerk tracks mastery and discoveries automatically.',
        '</Class_System_Rules>',
    ];

    const dynLines = [
        `<Class_System_Context active="${classState.activeClassName}" mastery="${classState.mastery}/100" tier="${classState.tier}">`,
    ];
    if (classState.capstonePending) {
        dynLines.push(`CAPSTONE PENDING (99/100): ${card?.unlocks?.mastered?.capstoneTrial || 'Present a defining trial to complete mastery.'}`);
    }
    if (classState.forcedArc) {
        dynLines.push(`FORCED CLASS ARC: ${classState.forcedArc.className} (Cause: ${classState.forcedArc.cause}).`);
    }
    if (classState.ambition) {
        const unmet = (classState.ambition.steps || []).filter(s => !s.done).map(s => s.label);
        dynLines.push(`[CLASS_AMBITION_HOOK] Pinned Ambition: ${classState.ambition.targetName} (${classState.ambition.status})${unmet.length ? ` | Remaining: ${unmet.join('; ')}` : ''}`);
    }
    if (lorebookHints) {
        dynLines.push(`World Class Lore:\n${lorebookHints}`);
    }
    if (oocClassesCommand) {
        dynLines.push('[CLASS_SYSTEM_OOC_COMMAND] User requested OOC class overview: briefly summarize active mastery, ambition, and visible class paths.');
    }
    dynLines.push('</Class_System_Context>');

    return {
        staticText: staticLines.join('\n'),
        dynamicText: dynLines.join('\n'),
    };
}

export function buildClassCardCompilerMessages({ className, schema, lorebookText = '' }) {
    const attrs = (schema?.attributes || []).map(a => typeof a === 'string' ? a : `${a.id} (${a.label})`).join(', ');
    const saves = (schema?.saves || []).map(s => typeof s === 'string' ? s : `${s.id} (${s.label})`).join(', ');
    const skills = (schema?.skills || []).join(', ');

    return [
        {
            role: 'system',
            content: [
                'You are the GameFramework Class Card Compiler. Return ONLY a valid JSON Class Card tailored to the active RPG System Schema.',
                `Active Attributes: ${attrs}`,
                `Active Saves: ${saves}`,
                `Active Skills: ${skills}`,
                'JSON shape: { "name": "...", "brief": "...", "progression": { "combatTier": "low|medium|high", "hitDie": "d6|d8|d10|d12", "favoredSaves": ["saveId"], "primaryStats": ["attrId"] }, "unlocks": { "novice": {"skill":{"name":"...","category":"Passive","description":"flavor/narrative description","effect":"concrete mechanical effect"}}, "apprentice": {"skill":{"name":"...","category":"Active","description":"...","effect":"...","uses":2,"maxUses":2}, "bonus":{"type":"skill","target":"...","value":1}}, "adept": {"skill":{"name":"...","category":"Active","description":"...","effect":"...","uses":1,"maxUses":1}}, "expert": {"skill":{"name":"...","category":"Utility","description":"...","effect":"...","uses":1,"maxUses":1}, "bonus":{"type":"save","target":"saveId","value":1}}, "mastered": {"skill":{"name":"...","category":"Capstone","description":"...","effect":"..."}, "capstoneTrial":"..."} }, "promotionSeeds": [{"name":"...","condition":"...","brief":"..."}] }',
                'Every tier skill MUST include both a concise "description" (what it is) and a concrete mechanical "effect" (dice, bonuses, action economy, or conditions).',
            ].join('\n'),
        },
        {
            role: 'user',
            content: `Compile Class Card for: ${className}\n${lorebookText ? `\nRelevant Lore:\n${lorebookText.slice(0, 3000)}` : ''}`,
        },
    ];
}

export function buildOfflineLorebookDiscoveries({ lorebookEntries = [], rpgState = {}, classState = {}, allowLewdClasses = false }) {
    const discoverables = [];
    const hybrids = [];
    const activeName = classState?.activeClassName || 'Warrior';

    // Mine party companion classes as learnable discoverables
    for (const m of Object.values(rpgState?.party || {})) {
        if (m.className && m.className.toLowerCase() !== activeName.toLowerCase()) {
            discoverables.push({
                name: m.className,
                condition: `Train under or study alongside ${m.name}.`,
            });
        }
    }

    // Mine lorebook entries mentioning orders/guilds/schools/classes
    for (const e of lorebookEntries || []) {
        const text = `${e.title || ''} ${e.content || ''}`;
        if (!allowLewdClasses && LEWD_DISCOVERY_RE.test(text)) continue;
        if (/\b(order|guild|school|sect|path|knight|mage|warden|blade|hunter|alchemist)\b/i.test(e.title || '')) {
            discoverables.push({
                name: e.title,
                condition: `Seek out the traditions of ${e.title} in the world.`,
            });
        }
    }

    // Guaranteed starter fallback options if none mined
    if (!discoverables.length) {
        discoverables.push(
            { name: 'Spellsword', condition: 'Blend martial combat with arcane channeling in battle.' },
            { name: 'Shadowstalker', condition: 'Complete a stealth infiltration without being detected.' },
        );
    }
    if (!hybrids.length) {
        hybrids.push({
            name: `Arcane ${activeName}`,
            parents: [activeName, 'Arcanist'],
            condition: `Reach Adept (50/100) in ${activeName} and channel magic in combat.`,
        });
    }

    return {
        promotions: [
            { name: `High ${activeName}`, condition: `Master ${activeName} (100/100) and overcome a worthy trial.`, brief: `Ascended evolution of ${activeName}.` },
            { name: `${activeName} Paragon`, condition: `Master ${activeName} (100/100) and forge a legend in your craft.`, brief: `Legendary pinnacle of ${activeName}.` },
        ],
        discoverables: discoverables.slice(0, 6),
        hybrids: hybrids.slice(0, 3),
    };
}

/**
 * Relevance-ranked, budget-aware Lorebook entry selector (Multihog class-system-lorebooks parity).
 */
export function scoreLorebookEntries(entries = [], queryTerms = [], maxChars = 6000) {
    const terms = queryTerms
        .flatMap(t => String(t || '').toLowerCase().split(/[^a-z0-9]+/))
        .filter(t => t.length >= 3);
    const domainHints = ['class', 'order', 'guild', 'school', 'sect', 'path', 'magic', 'skill', 'ability', 'spell', 'martial', 'rank', 'tier', 'title'];

    const scored = (entries || []).map(e => {
        const titleL = String(e.title || '').toLowerCase();
        const bodyL = String(e.content || '').toLowerCase();
        const keysL = (e.keys || []).join(' ').toLowerCase();
        let score = 0;
        for (const t of terms) {
            if (titleL.includes(t)) score += 12;
            if (keysL.includes(t)) score += 8;
            if (bodyL.includes(t)) score += 3;
        }
        for (const h of domainHints) {
            if (titleL.includes(h)) score += 4;
            if (bodyL.includes(h)) score += 1;
        }
        return { entry: e, score };
    }).sort((a, b) => b.score - a.score);

    const out = [];
    let used = 0;
    for (const { entry } of scored) {
        const line = `[${entry.title || 'Lore'}]: ${String(entry.content || '').slice(0, 650)}`;
        if (used + line.length > maxChars && out.length > 0) break;
        out.push(line);
        used += line.length + 1;
        if (out.length >= 16) break;
    }
    return out.join('\n');
}

export function buildAiClassDiscoveryMessages({
    classState = {},
    rpgState = {},
    lorebookText = '',
    recentText = '',
    allowLewdClasses = false,
}) {
    const active = classState.activeClassName || 'Warrior';
    const existing = [
        active,
        ...(classState.roster?.promotions || []).map(x => x.name),
        ...(classState.roster?.hybrids || []).map(x => x.name),
        ...(classState.roster?.discoverables || []).map(x => x.name),
    ].join(', ');
    const party = Object.values(rpgState?.party || {}).map(m => `${m.name} (${m.className})`).join(', ') || 'None';

    return [
        {
            role: 'system',
            content: [
                'You are the GameFramework Class Discovery Architect. Propose lore-grounded class paths the player could realistically discover or hybridize into.',
                allowLewdClasses
                    ? 'Adult/lewd class archetypes are allowed if appropriate to the setting.'
                    : 'STRICT: Do NOT propose any sexual, lewd, succubus, bimbo, or NSFW class names.',
                'Return ONLY valid JSON: { "promotions": [{ "name": "...", "condition": "Master active class (100/100) + concrete trial", "brief": "1-sentence summary" }], "discoverables": [{ "name": "...", "condition": "concrete in-world unlock condition", "brief": "1-sentence summary" }], "hybrids": [{ "name": "...", "parents": ["ClassA", "ClassB"], "condition": "...", "brief": "..." }] }',
                'Suggest 2 promotion paths for the active class, 2-4 discoverables, and 1-2 hybrids not already listed in Existing Classes.',
            ].join('\n'),
        },
        {
            role: 'user',
            content: [
                `Active Class: ${active} (Mastery ${classState.mastery ?? 0}/100, Tier ${classState.tier || 'novice'})`,
                `Party Companions: ${party}`,
                `Existing Classes (do not repeat): ${existing}`,
                recentText ? `\nRecent Story Context:\n${recentText.slice(0, 1800)}` : '',
                lorebookText ? `\nWorld Lorebook Excerpts:\n${lorebookText.slice(0, 3500)}` : '',
            ].filter(Boolean).join('\n'),
        },
    ];
}

export function buildAmbitionChecklistMessages({ targetName, kind = 'discoverable', condition = '', classState = {}, lorebookText = '' }) {
    return [
        {
            role: 'system',
            content: [
                'You are the GameFramework Ambition Architect. Create a 2-to-4 step milestone checklist for pursuing a target class.',
                'Include 1-2 "mechanical" steps (e.g. mastery milestone) and 1-2 concrete "narrative" steps grounded in world lore.',
                'Return ONLY valid JSON: { "steps": [{ "id": "s1", "label": "...", "type": "mechanical|narrative" }] }',
            ].join('\n'),
        },
        {
            role: 'user',
            content: [
                `Target Class: ${targetName} (${kind})`,
                `Current Class: ${classState.activeClassName || 'Warrior'} (${classState.mastery ?? 0}/100)`,
                condition ? `Known Unlock Condition: ${condition}` : '',
                lorebookText ? `\nRelevant Lore:\n${lorebookText.slice(0, 2500)}` : '',
            ].filter(Boolean).join('\n'),
        },
    ];
}
