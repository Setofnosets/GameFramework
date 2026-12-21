/**
 * Dynamic Schema-Aware Class System Prompts & Offline Lorebook Discovery Miner.
 * Pure JS — zero DOM/SillyTavern dependencies.
 */

import { CLASS_SYSTEM_MAX_NPC_CONTEXT, LEWD_DISCOVERY_RE } from './constants.js';
import { containsWholeTerm, distinctiveTokens } from './grounding.js';

export const DEFAULT_CLASS_SYSTEM_COMPANIONS_ADDENDUM = [
    'Companion & NPC Class Tracking (Opt-In): You may target party companions or recurring NPCs using bracketed [Name] syntax before the colon, e.g.:',
    '*(Class mastery progress [Lyra]: Cleric +moderate — healed the vanguard)*, *(Class change [Lyra]: Cleric → Paladin. Reason: ...)*, *(Ambition progress [Lyra]: Paladin [n1]. Milestone: ...)*, or <!-- Ambition hook [Lyra]: Paladin [n1] — rumor of a sunken chapel -->.',
].join('\n');

export const DEFAULT_RACE_SYSTEM_ADDENDUM = [
    'Race & Species Registry (Opt-In): Honor canonical World Races and innate/awakened racial traits consistently across PC, companions, NPCs, and enemies. You may emit *(Race: <RaceName>)* or *(Bloodline awakened: <RaceName> — reason)*.',
].join('\n');

export const DEFAULT_RACE_EVOLUTIONS_ADDENDUM = [
    'Racial Evolutions (Opt-In): Permanent species upgrades replace prior racial skills cleanly. Emit *(Evolution option revealed/ready/updated/lost: <RaceName>...)*, *(Race evolution: <Old> → <New>. Reason: ...)*, *(Lineage ambition progress: <Target> [<step-id>]. Milestone: ...)*, or <!-- Lineage hook: <Target> [<step-id>] — lead -->.',
].join('\n');

export const DEFAULT_TRANSFORMATIONS_ADDENDUM = [
    'Transformations & Alternate Forms (Opt-In): Support toggleable forms (*(Transformation discovered/unlocked/active/ended: <FormName>)*) and forced species overwrites (*(Forced race change: <Old> → <New>. Cause: ...)*, *(Race reclaimed: <RaceName>. Reason: ...)*).',
].join('\n');

export function buildAmbitionHookLines(ambition, subjectName = '', { mode = 'class' } = {}) {
    if (!ambition || !ambition.targetName) return [];
    const prefix = mode === 'lineage' ? 'Lineage Ambition' : 'Class Ambition';
    const progressTag = mode === 'lineage' ? 'Lineage ambition progress' : 'Ambition progress';
    const hookTag = mode === 'lineage' ? 'Lineage hook' : 'Ambition hook';
    const who = subjectName ? ` [${subjectName}]` : '';
    const steps = Array.isArray(ambition.steps) ? ambition.steps : [];
    const doneSteps = steps.filter(s => s.done);
    const unmetNarrative = steps.filter(s => !s.done && s.type !== 'mechanical');
    const unmetMechanical = steps.filter(s => !s.done && s.type === 'mechanical');
    const lines = [];

    if (ambition.status === 'blocked') {
        lines.push(`${prefix}${who}: ${ambition.targetName} (BLOCKED — surface an alternate route or resolution hook).`);
        return lines;
    }
    if (ambition.status === 'ready') {
        lines.push(`${prefix}${who}: ${ambition.targetName} (READY — all milestones complete; offer transition when fitting. Do NOT emit ${progressTag} or ${hookTag}).`);
        return lines;
    }
    if (unmetNarrative.length === 0 && unmetMechanical.length > 0) {
        lines.push(`${prefix}${who}: ${ambition.targetName} (ALL NARRATIVE MILESTONES COMPLETE — waiting on auto-tracked mechanical steps only. Do NOT emit ${progressTag} or ${hookTag}).`);
        if (doneSteps.length) lines.push(`  Already completed (✓ off-limits): ${doneSteps.map(s => `[${s.id}] ${s.label}`).join('; ')}`);
        lines.push(`  Auto-tracked mechanical (○ off-limits): ${unmetMechanical.map(s => `[${s.id}] ${s.label}`).join('; ')}`);
        return lines;
    }

    lines.push(`${prefix}${who}: ${ambition.targetName} (${ambition.status || 'active'})`);
    for (const s of unmetNarrative) {
        lines.push(`  - [${s.id}] ${s.label}`);
        const activeHooks = (s.hooks || []).filter(h => h && h.status === 'active');
        for (const h of activeHooks) {
            lines.push(`    • Active planted lead: ${h.summary}`);
        }
    }
    const generalHooks = (ambition.hooks || []).filter(h => h && h.status === 'active');
    for (const h of generalHooks) {
        lines.push(`  • General active lead: ${h.summary}`);
    }
    if (doneSteps.length) {
        lines.push(`  Already completed (✓ off-limits): ${doneSteps.map(s => `[${s.id}] ${s.label}`).join('; ')}`);
    }
    if (unmetMechanical.length) {
        lines.push(`  Auto-tracked mechanical (○ off-limits): ${unmetMechanical.map(s => `[${s.id}] ${s.label}`).join('; ')}`);
    }
    return lines;
}

export function buildClassSystemContext({
    classState,
    codex = {},
    races = {},
    forms = {},
    config = {},
    lorebookHints = '',
    presentNames = [],
    recentNarrative = '',
    oocClassesCommand = false,
}) {
    if (!classState) return { staticText: '', dynamicText: '' };
    const card = codex[classState.activeClassId];
    const csCfg = config?.classSystem || {};
    const trackCompanions = Boolean(csCfg.trackCompanions);
    const racesEnabled = Boolean(csCfg.racesEnabled);
    const evolutionsEnabled = racesEnabled && Boolean(csCfg.raceEvolutionsEnabled);
    const transformationsEnabled = racesEnabled && Boolean(csCfg.transformationsEnabled);

    const staticLines = [
        '<Class_System_Rules>',
        'The player uses a Dynamic Class System (Mastery 0-100 across Novice/Apprentice/Adept/Expert/Mastered).',
        'Strict OOC Identity: Class names, mastery scores, ambitions, and promotion trees are strictly OOC meta-information — NPCs never know them in-character unless visibly manifested.',
        'Dual-Track Mastery: Combat encounters, class-skill usage, and level-ups award automatic code ticks. Meaningful non-combat class deeds, roleplay breakthroughs, training time-skips, and Narrated Combat award narrative mastery (+minor=+5, +moderate=+12, +major=+25).',
        'Organic Discovery Triggers: Surface new promotions, hybrids, or discoverables when encountering mentors, guilds/orders, companion fighting styles, grimoires/relics, rituals, or curses.',
        'Ambition Hook Continuity & No Repeat Milestones: When planting a subtle lead/breadcrumb for an unmet narrative ambition step, emit an invisible HTML comment <!-- Ambition hook: <ClassName> [<step-id>] — <concise lead> --> (and <!-- Ambition hook closed: ... --> to retire stale leads). When completing a milestone, cite its exact [step-id]: *(Ambition progress: <ClassName> [<step-id>]. Milestone: <summary>)*. Never re-emit already-completed (✓) or auto-tracked mechanical (○) steps.',
        csCfg.parseInlineAnnotations
            ? 'You may emit inline *(Class change: Old → New. Reason: ...)* (Old = None for a first class), *(Class mastery progress: Class +minor|moderate|major — reason)*, *(Class mastery: Class. Mastery achieved)*, *(Class reclaimed: Class. Reason: ...)*, or *(Class option revealed: Name — Discoverable. Condition: ...)*.'
            : 'Do NOT emit OOC class tags in prose (except invisible <!-- Ambition hook: ... --> comments if planting leads); the external Clerk tracks mastery and discoveries automatically.',
    ];
    if (trackCompanions) staticLines.push(DEFAULT_CLASS_SYSTEM_COMPANIONS_ADDENDUM);
    if (racesEnabled) staticLines.push(DEFAULT_RACE_SYSTEM_ADDENDUM);
    if (evolutionsEnabled) staticLines.push(DEFAULT_RACE_EVOLUTIONS_ADDENDUM);
    if (transformationsEnabled) staticLines.push(DEFAULT_TRANSFORMATIONS_ADDENDUM);
    staticLines.push('</Class_System_Rules>');

    const dynLines = [
        classState.activeClassName
            ? `<Class_System_Context active="${classState.activeClassName}" mastery="${classState.mastery}/100" tier="${classState.tier}">`
            : '<Class_System_Context active="none">',
    ];
    if (!classState.activeClassName) {
        dynLines.push(csCfg.parseInlineAnnotations
            ? 'The player has NO class yet. When they choose or are granted one in the story, mark it with *(Class change: None → <Class>. Reason: ...)*.'
            : 'The player has NO class yet. When they choose or are granted one in the story, narrate it clearly; the Clerk records it.');
    }
    if (classState.capstonePending) {
        dynLines.push(`CAPSTONE PENDING (99/100): ${card?.unlocks?.mastered?.capstoneTrial || 'Present a defining trial to complete mastery.'}`);
    }
    if (classState.forcedArc) {
        dynLines.push(`FORCED CLASS ARC: ${classState.forcedArc.className} (Cause: ${classState.forcedArc.cause}).`);
    }

    const hookLines = [];
    if (classState.ambition) {
        hookLines.push(...buildAmbitionHookLines(classState.ambition, '', { mode: 'class' }));
    }

    if (racesEnabled) {
        if (classState.raceName) {
            const rCard = races?.[classState.raceId];
            dynLines.push(`Active Race: ${classState.raceName}${classState.bloodlineAwakened ? ' [Bloodline Awakened]' : ''}${rCard?.traits?.summary ? ` — ${rCard.traits.summary}` : ''}`);
        }
        if (classState.forcedRaceArc) {
            dynLines.push(`Forced Race Arc Active: ${classState.forcedRaceArc.raceName} (Prior: ${classState.forcedRaceArc.priorRaceName}, Cause: ${classState.forcedRaceArc.cause})`);
        }
        const sealedRaces = Object.values(classState.raceHistory || {}).filter(h => h?.reclaimLocked).map(h => h.name);
        if (sealedRaces.length) dynLines.push(`Sealed Past Races: ${sealedRaces.join(', ')}`);
        if (classState.activeFormName) {
            const fCard = forms?.[classState.activeFormId];
            const lasts = fCard?.duration?.mode === 'combat' ? ', lasts only for combat' : fCard?.duration?.mode === 'rounds' ? `, lasts ${fCard.duration.rounds} rounds` : ', held at will';
            dynLines.push(`Active Transformation Form: ${classState.activeFormName} (${fCard?.replaceSkills ? 'Full-Shift' : 'Additive Aspect'}${lasts})`);
        }
        if (evolutionsEnabled && classState.raceRoster?.evolutions?.length) {
            dynLines.push(`Known Evolutions: ${classState.raceRoster.evolutions.map(e => `${e.name} [${e.status}]`).join(', ')}`);
        }
        if (transformationsEnabled && classState.raceRoster?.transformations?.length) {
            dynLines.push(`Known Transformations: ${classState.raceRoster.transformations.map(t => `${t.name} [${t.status}]`).join(', ')}`);
        }
        const worldRaces = Object.values(races || {}).filter(r => r?.name).slice(0, 6);
        if (worldRaces.length) {
            dynLines.push(`Canonical World Races: ${worldRaces.map(r => `${r.name}${r.traits?.summary ? ` (${r.traits.summary.slice(0, 60)})` : ''}`).join(' | ')}`);
        }
        if (classState.raceAmbition) {
            hookLines.push(...buildAmbitionHookLines(classState.raceAmbition, '', { mode: 'lineage' }));
        }
    }

    if (trackCompanions && classState.companions && typeof classState.companions === 'object') {
        const allComps = Object.values(classState.companions).filter(c => c && !c.paused);
        const partyComps = allComps.filter(c => c.role === 'party');
        if (partyComps.length) {
            dynLines.push(`Party Companion Classes: ${partyComps.map(c => `${c.name} (${c.raceName ? `${c.raceName} / ` : ''}${c.activeClassName ? `${c.activeClassName} ${c.mastery}/100` : 'no class'})`).join(' | ')}`);
        }
        const presentSet = new Set((presentNames || []).map(n => String(n || '').toLowerCase().trim()));
        const recentLower = String(recentNarrative || '').toLowerCase();
        const relevantNpcs = allComps
            .filter(c => c.role !== 'party' && (
                presentSet.has(String(c.name || '').toLowerCase())
                || (recentLower && recentLower.includes(String(c.name || '').toLowerCase()))
                || c.forcedArc
                || c.ambition
            ))
            .slice(0, CLASS_SYSTEM_MAX_NPC_CONTEXT);
        if (relevantNpcs.length) {
            dynLines.push(`Tracked NPC Classes: ${relevantNpcs.map(c => `${c.name} (${c.activeClassName ? `${c.activeClassName} ${c.mastery}/100` : 'no class'})`).join(' | ')}`);
        }
        for (const c of [...partyComps, ...relevantNpcs]) {
            if (c.ambition) hookLines.push(...buildAmbitionHookLines(c.ambition, c.name, { mode: 'class' }));
            if (racesEnabled && c.raceAmbition) hookLines.push(...buildAmbitionHookLines(c.raceAmbition, c.name, { mode: 'lineage' }));
        }
    }

    if (hookLines.length) {
        dynLines.push('[CLASS_AMBITION_HOOK]', ...hookLines, '[/CLASS_AMBITION_HOOK]');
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
    const activeName = classState?.activeClassName || '';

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
/**
 * Ranks lorebook entries for a compiler prompt.
 * strict: only entries that mention a query name (or one of its distinctive words) as a whole word,
 * so a race compile does not pick up lore about unrelated species. Used by race/form/lineage compiles.
 */
export function scoreLorebookEntries(entries = [], queryTerms = [], maxChars = 6000, { strict = false } = {}) {
    if (strict) {
        const names = queryTerms.map(t => String(t || '').trim()).filter(Boolean);
        const needles = [...new Set([...names, ...names.flatMap(distinctiveTokens)])];
        if (!needles.length) return '';
        entries = (entries || []).filter(e => {
            const hay = `${e.title || ''}\n${(e.keys || []).join(', ')}\n${e.content || ''}`;
            return needles.some(n => containsWholeTerm(hay, n));
        });
    }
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
    const active = classState.activeClassName || '';
    const existing = [
        active,
        ...(classState.roster?.promotions || []).map(x => x.name),
        ...(classState.roster?.hybrids || []).map(x => x.name),
        ...(classState.roster?.discoverables || []).map(x => x.name),
    ].filter(Boolean).join(', ') || 'None';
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
                active
                    ? `Active Class: ${active} (Mastery ${classState.mastery ?? 0}/100, Tier ${classState.tier || 'novice'})`
                    : 'Active Class: none yet (suggest starting classes instead of promotions)',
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
                classState.activeClassName ? `Current Class: ${classState.activeClassName} (${classState.mastery ?? 0}/100)` : 'Current Class: none yet',
                condition ? `Known Unlock Condition: ${condition}` : '',
                lorebookText ? `\nRelevant Lore:\n${lorebookText.slice(0, 2500)}` : '',
            ].filter(Boolean).join('\n'),
        },
    ];
}
