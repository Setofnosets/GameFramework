/**
 * Batched Clerk Protocol:
 * Compiles ONE structured JSON-extraction prompt covering all enabled Phase 1 trackers
 * and robustly parses + validates the Clerk's JSON response.
 * Pure JS — zero DOM/SillyTavern dependencies.
 */

import { stripDialogueColors } from '../core/entities/dialogue-color.js';
import { resolveBondFields } from './bonds.js';
import { resolveAllTrackers } from './custom-trackers.js';
import { clerkNpcStateView } from '../core/entities/npc-forms.js';
import { npcAiSchema, npcCardLayout } from './npcs.js';
import { isNpcPresent } from '../core/entities/npc-casting.js';
import { isEmptySectionValue } from '../core/entities/card-sections.js';
import { resolveProgressionRules, resolveAdvancementRules } from './rpg-sheet.js';
import { advancementClerkFields, advancementClerkRules } from './advancement-clerk.js';
import { isProgressionActive } from '../core/rulesets/progression.js';
import { getRuleset } from '../core/rulesets/rulesets.js';
import { resolveCardProfile, isBlockOn, pruneRpgSheetClerkSchema, clerkUnitSnapshot, clerkProfileRules, poolDeltasTemplate } from '../core/entities/card-profiles.js';
import { resolveSectionLayout, aiSectionSpec } from '../core/entities/card-sections.js';
import { playerCardClerkPart } from './player-card.js';
import { isPlaceholderClassName } from '../core/class-system/engine.js';
import { defeatClerkPart } from './defeat.js';
import { planClerkPart } from './plan-run.js';
import { isNarratedCombatOn, narratedCombatClerkPart, narratedCombatClerkSnapshot } from './narrated-combat.js';

/** "none" for an empty or placeholder class ("N/A", "None", ...), else the class name. */
function pcClassLabel(name) {
    const n = String(name || '').trim();
    return isPlaceholderClassName(n) ? 'none (classless)' : n;
}

/** On-screen NPCs whose AI-updatable card sections are still empty (so the Clerk can fill them). */
export function npcCardGaps(config, npcState, worldState, limit = 6) {
    const present = new Set(Object.values(worldState?.cast || {})
        .filter(c => c?.presence === 'present')
        .map(c => String(c.name || '').toLowerCase())
        .filter(Boolean));
    if (!present.size) return [];
    return Object.values(npcState?.records || {})
        .filter(r => r?.name && isNpcPresent(r, present))
        .map(r => {
            const empty = npcCardLayout(config, r)
                .filter(e => e.storage === 'section' && e.aiUpdate && isEmptySectionValue(r.sections?.[e.id]))
                .map(e => e.id);
            return empty.length ? { name: r.name, emptySections: empty } : null;
        })
        .filter(Boolean)
        .slice(0, limit);
}
import { extractJsonObject } from '../core/prompt/json-extract.js';

export function buildClerkMessages({
    config,
    state = {},
    recentMessages = [],
    latestAssistantText = '',
    userName = 'User',
    lorebookContext = '',
    allowedModules = null,
}) {
    const enabled = config?.modules || {};
    const allowSet = Array.isArray(allowedModules) ? new Set(allowedModules) : null;
    const isModOn = (mid) => (mid === 'narratedCombat'
        ? isNarratedCombatOn(config)
        : Boolean(enabled[mid === 'maps' ? 'dungeonMaps' : mid])) && (!allowSet || allowSet.has(mid));
    const schemaParts = [];
    const progRules = isModOn('rpgSheet') ? resolveProgressionRules(state.rpgSheet, { config }) : null;
    const aiPointAwards = Boolean(isProgressionActive(progRules) && progRules.aiBonusAwards);
    const advRules = isModOn('rpgSheet') ? resolveAdvancementRules(state.rpgSheet, { config }) : null;
    // Card profile of the PC: hidden / non-AI blocks leave the rpgSheet schema (legacy = unchanged).
    const sheetPc = state.rpgSheet?.pc || null;
    const cardProfile = isModOn('rpgSheet')
        ? resolveCardProfile(getRuleset(config?.rpg?.rulesetId || state.rpgSheet?.rulesetId, config?.rpg?.customSchemas), sheetPc)
        : null;
    const cardAi = (id) => !cardProfile || cardProfile.legacy || isBlockOn(cardProfile, id, 'aiUpdate');
    const cardSectionSpec = cardProfile && !cardProfile.legacy && isBlockOn(cardProfile, 'sections', 'aiUpdate')
        ? aiSectionSpec(resolveSectionLayout(config, sheetPc), { mode: 'update' })
        : null;
    // Automatic narrative player card (RPG Sheet off).
    const playerCard = !isModOn('rpgSheet') && (!allowSet || allowSet.has('rpgSheet') || allowSet.has('playerCard'))
        ? playerCardClerkPart(config, state.rpgSheet)
        : null;

    if (isModOn('world')) {
        schemaParts.push(`"world": {
  "time": "string (only if changed; format: ${config.world?.timeFormat || 'day_12h'})",
  "location": "string (only if changed)",
  "weather": "string (only if changed)",
  "arcPhase": "Setup|Escalation|Complication|Crisis|Resolution (only if changed)",
  "scenePhase": "Early Simmer|Building|Midpoint Tension|Climax|Breather (only if changed)",
  "pc": { "outfit": "string", "position": "string", "visibleCondition": "string", "carrying": ["string"] },
  "scene": { "here": ["Name or +NewName"], "remote": ["Name"] },
  "cast": [{ "name": "string", "presence": "present|remote|offscreen", "outfit": "string", "position": "string", "mood": "string", "agenda": "string", "secret": "string" }],
  "threadsAdd": ["string"],
  "threadsRemove": ["string"],
  "seedsAdd": ["string"],
  "seedsRemove": ["string"],
  "timers": ["string"],
  "offscreenAdd": ["string"]
}`);
    }

    if (isModOn('bonds')) {
        const fields = resolveBondFields(config.bonds).map(f => `${f.id} (${f.type === 'meter' ? `delta number, max ±${config.bonds?.maxDeltaPerTurn ?? 15}` : 'string'})`).join(', ');
        schemaParts.push(`"bonds": {
  "updates": [{ "name": "NPC Name", "changes": { ${fields} }, "reason": "short reason" }]
}`);
    }

    if (isModOn('notebook')) {
        schemaParts.push(`"notebook": {
  "addTruths": [{ "truth": "string", "hiddenFrom": ["PC"], "when": "reveal trigger", "changes": "stakes" }],
  "addClues": [{ "truthId": "T1", "text": "exact clue planted in the reply" }],
  "revealTruths": [{ "truthId": "T1", "how": "out|learned" }]
}`);
    }

    const npcAi = isModOn('npcs') ? npcAiSchema(config) : null;
    if (isModOn('npcs')) {
        schemaParts.push(`"npcs": {
  "create": [{ ${npcAi.createTemplate} }],
  "update": [{ "name": "Existing NPC Name", "field": "${npcAi.updateFields}", "op": "~|+|-", "value": "string" }],
  "current": [{ "name": "Existing NPC Name", "op": "add|remove", "aspect": "outfit|injury|condition|ability|alignment|agenda|other", "text": "short concrete description", "duration": "temporary|permanent", "turns": 0, "id": "entry id (for remove)" }],
  "swapForm": [{ "name": "Existing NPC Name", "toForm": "form name from npcState.possibleSwaps", "reason": "what happened in the story" }]
}`);
    }

    if (isModOn('customTrackers')) {
        const allTrackers = resolveAllTrackers(state.customTrackers, config);
        const activeTrackers = allTrackers.filter(t => t.status !== 'archived');
        const dynEnabled = Boolean(config.customTrackers?.dynamicEnabled);
        if (activeTrackers.length || dynEnabled) {
            const list = activeTrackers.map(s => `"${s.id}": ${s.kind === 'text' ? '"string"' : '{ ...fields }'}`).join(', ');
            if (dynEnabled) {
                const activeDyn = activeTrackers.filter(t => t.origin === 'dynamic');
                const curTemp = activeDyn.filter(t => t.scope === 'temporary').length;
                const curPerm = activeDyn.filter(t => t.scope === 'permanent').length;
                const maxTemp = config.customTrackers?.maxTemporary ?? 4;
                const maxPerm = config.customTrackers?.maxPermanent ?? 4;
                schemaParts.push(`"customTrackers": {
  "trackers": { ${list} },
  "spawnTrackers": [{ "name": "string", "scope": "temporary|permanent", "goal": "string", "expiryCondition": "string (for temporary)", "kind": "fields|text", "fields": [{ "id": "slug", "label": "string", "type": "meter|number|text|checklist|list", "max": 100, "display": "optional style", "color": "optional color" }], "initialValues": {} }],
  "retireTrackers": [{ "id": "trackerId", "reason": "why this temporary arc resolved" }]
} // Dynamic caps: Temporary ${curTemp}/${maxTemp}, Permanent ${curPerm}/${maxPerm}`);
            } else {
                schemaParts.push(`"customTrackers": { "trackers": { ${list} } }`);
            }
        }
    }

    if (isModOn('chatter')) {
        schemaParts.push(`"chatter": { "speaker": "NPC Name", "text": "private thought <= ${config.chatter?.maxWords || 30} words" }`);
    }

    if (isModOn('rpgSheet') && !config._combatBoardActive) {
        const cardExtras = [poolDeltasTemplate(sheetPc, cardProfile)].filter(Boolean);
        const cardPcExtras = cardSectionSpec?.ids.length ? [`"sections": { ${cardSectionSpec.template} }`] : [];
        schemaParts.push(pruneRpgSheetClerkSchema(`"rpgSheet": {
  "pc": {
    "hp": 25,
    "willpower": 20,${isModOn('classSystem') ? '' : `
    "className": "string",`}
    "statuses": [{ "name": "string", "description": "short cause", "effect": "mechanical penalty/bonus", "duration": "2 rounds" }],
    "traits": [{ "name": "string", "description": "what it is", "effect": "mechanical bonus" }],
    "abilities": [{ "name": "string", "category": "Active|Passive|Utility", "description": "what it does", "effect": "concrete mechanical effect", "uses": 1, "maxUses": 1 }]
  },${advancementClerkFields(advRules)}${aiPointAwards ? `
  "awardPoints": [{ "unit": "pc", "pool": "${progRules.pools.map(p => p.id).join('|')}", "amount": 1, "reason": "short in-story reason" }],` : ''}
  "questsAdd": [{ "title": "string", "giver": "string", "deadline": "Day 2, 06:00 PM", "objectives": ["string"] }],
  "questsUpdate": [{ "title": "string", "status": "active|completed|failed" }]
}`, cardProfile, cardExtras, cardPcExtras));
    }

    if (playerCard && !config._combatBoardActive) {
        schemaParts.push(playerCard.schemaText);
    }

    if (isModOn('economy') && !config._combatBoardActive) {
        schemaParts.push(`"economy": {
  "addItems": [{ "name": "string", "category": "weapon|armor|consumable|gear|key", "rarity": "Common|Uncommon|Rare", "qty": 1, "value": 10 }],
  "currencyDelta": { "gold": 0 }
}`);
    }

    if (isModOn('factions')) {
        schemaParts.push(`"factions": {
  "upsert": [{ "name": "Faction Name", "reputationDelta": 0, "heatDelta": 0, "territory": "string", "goals": "string" }]
}`);
    }

    if (isModOn('classSystem')) {
        const cs = config.classSystem || {};
        const extraTypes = [
            'ambition_hook', 'ambition_hook_closed', 'class_reclaimed',
            ...(cs.racesEnabled ? ['race_set', 'bloodline_awakened'] : []),
            ...(cs.racesEnabled && cs.raceEvolutionsEnabled ? ['race_evolution', 'evolution_revealed', 'evolution_ready', 'lineage_ambition_progress', 'lineage_hook'] : []),
            ...(cs.racesEnabled && cs.transformationsEnabled ? ['forced_race_change', 'race_reclaimed', 'transformation_discovered', 'transformation_unlocked', 'transformation_active', 'transformation_ended'] : []),
        ].join('|');
        schemaParts.push(`"classSystem": {
  "events": [{ "type": "mastery_progress|mastery_achieved|class_change|forced_class_change|option_revealed|option_ready|ambition_progress|${extraTypes}", ${cs.trackCompanions ? '"targetCharacter": "optional companion/NPC name", ' : ''}"className": "string", "newClass": "class taken (class_change / forced_class_change)", "name": "string", "stepId": "optional step-id", "summary": "optional hook summary", "amount": "minor|moderate|major|number", "reason": "string", "condition": "string" }]
}`);
    }

    let narratedCombatPart = null;
    if (isModOn('narratedCombat')) {
        const rs = getRuleset(config?.rpg?.rulesetId || state.rpgSheet?.rulesetId, config?.rpg?.customSchemas);
        narratedCombatPart = narratedCombatClerkPart({
            statIds: enabled.rpgSheet ? (rs?.attributes || []).map(a => a.id).filter(Boolean) : [],
            defenseLabel: rs?.defenseLabel || 'AC',
        });
        schemaParts.push(narratedCombatPart.schemaText);
    }

    const defeatPart = config._combatBoardActive ? null : defeatClerkPart(config, state.defeat);
    if (defeatPart?.schemaText) schemaParts.push(defeatPart.schemaText);
    const planPart = planClerkPart(config, state);
    if (planPart) schemaParts.push(planPart.schemaText);

    if (isModOn('maps')) {
        schemaParts.push(`"maps": {
  "transactions": [{ "op": "create_node|move_pc|connect_nodes|discover_node|set_note", "id": "string", "label": "string", "from": "string", "to": "string", "note": "string" }]
}`);
    }

    const systemPrompt = [
        'You are the GameFramework State Clerk. Analyze the latest roleplay turn and output ONLY a single valid JSON object containing deltas for enabled modules.',
        'Rules:',
        '- Output ONLY raw JSON (no prose, no commentary). Omit any module or field that did not change.',
        `- NEVER include the player character ("${userName}", "Hero", "PC", "You", or the RPG Sheet PC) in world.scene.here, world.scene.remote, world.cast, or npcs.create. All player state belongs strictly in world.pc.`,
        '- Track outfits, positions, time, and present/offscreen cast accurately. Prefix brand-new characters in scene.here with "+".',
        '- Deep Currents (anti-churn): Mood, Agenda, Secret, and Threads move slowly. Do NOT rewrite them for minor beat-to-beat fluctuations; only update when a genuine shift occurred.',
        '- 3-Gate NPC Creation Test: Only create a new NPC dossier when a character passes ALL THREE gates — (1) Named (distinct proper name), (2) Voiced (spoke or acted with agency), and (3) Staked (has an ongoing hook/role in the story) — and is not already in Known NPCs.',
        '- 3-Tier Secrets Guidance: Distinguish minor personal quirks/habits (omit from Secrets), active hidden agendas/white lies (World secret or NPC secrets), and major plot-altering truths (Author\'s Notebook).',
        '- Never invent bond changes for characters absent from the turn.',
        ...(isModOn('npcs') ? [
            '- NPC Current State: the authored dossier is the baseline. Record visible, story-relevant changes as npcs.current entries (changed outfit, injury, new ability, alignment/allegiance shift, new agenda). "temporary" = will pass (bruise, disguise, rage; set "turns" if it clearly lasts N turns); "permanent" = lasting (lost eye, new power, defection). Remove entries (op "remove" with their id from npcState) when they resolve. Never re-add an entry that already exists.',
            '- NPC vitals: "sex" = biological sex, "gender" = gender identity (woman, man, non-binary, ...); infer gender from pronouns and how the story refers to them.',
            '- NPC card sections (the keys after canonLock in npcs.create) hold short entries. Fill them on create only from what the story shows; update them with "+" / "-" only when the story reveals something new.',
            ...(npcAi.sectionGuide ? [`- NPC section keys: ${npcAi.sectionGuide}.`] : []),
            '- npcCardGaps lists on-screen NPCs whose card sections are still empty. When the latest turn (or what you already know of them) shows one of those things (a goal, like, dislike, strength, flaw, fear, ability, preference ...), fill it with npcs.update { "field": "<section key>", "op": "+" }.',
            '- NPC Form Swaps: emit npcs.swapForm ONLY when the latest reply clearly shows one of the listed npcState.possibleSwaps triggers actually happening. Never swap on hints, threats or foreshadowing.',
        ] : []),
        ...(isModOn('rpgSheet') && !config._combatBoardActive ? [
            ...(cardAi('abilities') ? ['- rpgSheet.pc.abilities replaces the whole list: only send it when the PC gains or loses a NAMED ability, and include every ability they keep. Each entry is a real ability with a short Title Case name, a description and mechanics where they matter. Never put descriptions, knowledge or personality notes in abilities.'] : []),
            ...clerkProfileRules(sheetPc, cardProfile),
            ...(cardSectionSpec?.ids.length ? [`- rpgSheet.pc.sections: the player's card sections; send only keys the story newly reveals (lists replace the old list). Keys: ${cardSectionSpec.guide}.`] : []),
            ...(isProgressionActive(progRules) ? [
                '- Point allocation is on: the player spends their own points on attributes and skills. Never raise rpgSheet.pc.attributes or skill bonuses yourself for growth; level-ups grant points automatically.',
            ] : []),
            ...advancementClerkRules(advRules),
            ...(aiPointAwards ? [
                `- rpgSheet.awardPoints: rare bonus points (1-2) only for an exceptional story milestone (a mentor's training, a hard-won breakthrough). Pools: ${progRules.pools.map(p => `${p.id} = ${p.label}`).join(', ')}. Use "unit": "pc" or a party member key. Never award on routine scenes.`,
            ] : []),
        ] : []),
        ...(playerCard && !config._combatBoardActive ? playerCard.rules : []),
        ...(isModOn('rpgSheet') && !isModOn('classSystem') && !config._combatBoardActive && cardAi('classInfo') ? [
            `- rpgSheet.pc.className: set it only when the PC chooses, is granted or changes a class in the story (including their first class when the sheet says none / N/A). Current: ${pcClassLabel(sheetPc?.className)}.`,
        ] : []),
        ...(isModOn('classSystem') ? [
            `- Class changes: when the PC (or a tracked companion) chooses, is granted, is assigned or changes a class in the story, including their FIRST class when they have none, emit classSystem.events { "type": "class_change", "newClass": "<Class Name>", "reason": "..." }. Use forced_class_change only for curses / transformations. Current PC class: ${pcClassLabel(state.classSystem?.state?.activeClassName)}.`,
            '- Class Mastery Rubric (Earned-Only): Award 0 mastery on idle chatter. Emit mastery_progress ONLY for meaningful class deeds, Narrated Combat, or training time-skips: "minor" (+5) brief feat/practice, "moderate" (+12) decisive scene or dedicated training, "major" (+25) breakthrough or multi-day apprenticeship. Surface promotions/hybrids/discoverables on mentors, guilds, grimoires, rituals, or companion styles.',
        ] : []),
        ...(isModOn('customTrackers') && config.customTrackers?.dynamicEnabled ? [
            '- Dynamic Trackers: you MAY create trackers. Spawning one is a change, so it is exempt from the "omit what did not change" rule. When the latest turn starts a distinct multi-turn arc with a pressure that rises or falls (an alarm, countdown, ritual, heist, investigation, hunt, siege, escape), add a temporary tracker in customTrackers.spawnTrackers with 1-4 measurable fields and retire it with retireTrackers once the arc resolves. When a lasting campaign-wide system appears (a curse, corruption, base/ship, reputation with a power, a limited resource), spawn a permanent tracker. Prefer a tracker over a bare world.timers or threadsAdd note when the pressure has a number or stages worth watching.',
            '- Dynamic Trackers limits: stay within the caps shown beside the schema, never spawn a tracker whose name or purpose matches an existing one, and do not re-track what World State, Bonds, Quests, Factions or Class Mastery already hold (HP, gold, a bond meter, a quest checklist). Never create a tracker or field for XP or character level.',
            '- Tracker looks: each field may set "display" (meter: bar|orbs|slots|pill|colored; number: plain|pill|colored|orbs|slots; text: plain|pill|colored; list/checklist: plain|pills) and "color" (accent|red|orange|amber|green|teal|blue|purple|pink|gray|heat|vital; heat goes green to red as it rises, vital red to green). Use orbs or slots for small meters (max 8 or less), heat for danger, vital for health or integrity.',
        ] : []),
        ...(narratedCombatPart ? narratedCombatPart.rules : []),
        ...(defeatPart ? defeatPart.rules : []),
        ...(planPart ? planPart.rules : []),
        '- Include a concise "summary" string (<= 15 words) describing what changed.',
        '',
        'Expected JSON schema (all top-level keys optional):',
        `{\n  "summary": "short turn state summary",\n  ${schemaParts.join(',\n  ')}\n}`,
    ].join('\n');

    const snapshot = {};
    if (isModOn('world') && state.world) snapshot.world = state.world;
    if (isModOn('bonds') && state.bonds) snapshot.bonds = state.bonds;
    if (isModOn('notebook') && state.notebook) snapshot.notebook = state.notebook;
    if (isModOn('npcs') && state.npcs) {
        snapshot.knownNpcs = Object.values(state.npcs.records || {}).map(r => r.name);
        const npcState = Object.values(state.npcs.records || {})
            .map(r => clerkNpcStateView(r))
            .filter(Boolean)
            .slice(0, 12);
        if (npcState.length) snapshot.npcState = npcState;
        const gaps = npcCardGaps(config, state.npcs, state.world);
        if (gaps.length) snapshot.npcCardGaps = gaps;
    }
    if (isModOn('rpgSheet') && state.rpgSheet) {
        const pcSnap = state.rpgSheet.pc
            ? { ...state.rpgSheet.pc, name: (state.rpgSheet.pc.name === 'Hero' && userName && userName !== 'User') ? userName : state.rpgSheet.pc.name }
            : state.rpgSheet.pc;
        snapshot.rpgSheet = { pc: clerkUnitSnapshot(pcSnap, cardProfile), quests: state.rpgSheet.quests };
    }
    if (playerCard && !config._combatBoardActive) snapshot.playerCard = playerCard.snapshot;
    if (isModOn('classSystem') && state.classSystem?.state) {
        const cs = state.classSystem.state;
        snapshot.classSystem = {
            pc: { className: pcClassLabel(cs.activeClassName), mastery: cs.mastery || 0, tier: cs.tier || 'novice' },
            ...(Object.keys(cs.companions || {}).length ? {
                companions: Object.values(cs.companions).filter(Boolean).slice(0, 8)
                    .map(c => ({ name: c.name, className: pcClassLabel(c.activeClassName) })),
            } : {}),
        };
    }
    if (defeatPart?.snapshot) snapshot.defeat = defeatPart.snapshot;
    if (planPart) snapshot.storyNote = planPart.snapshot;
    if (narratedCombatPart) {
        const nc = narratedCombatClerkSnapshot(state.narratedCombat);
        snapshot.narratedCombat = nc || { active: false };
    }
    if (isModOn('factions') && state.factions) snapshot.factions = Object.keys(state.factions.factions || {});
    if (isModOn('customTrackers') && state.customTrackers) {
        const active = resolveAllTrackers(state.customTrackers, config).filter(t => t.status !== 'archived');
        if (active.length) {
            snapshot.customTrackers = active.map(t => ({
                id: t.id, name: t.name, ...(t.owner ? { owner: t.owner } : {}), scope: t.scope, kind: t.kind,
                values: state.customTrackers.values?.[t.id],
            }));
        }
    }

    const transcript = recentMessages
        .slice(-4)
        .map(m => `${m.is_user ? userName : (m.name || 'Narrator')}: ${stripDialogueColors(m.mes || '').slice(0, 1200)}`)
        .join('\n\n');

    const userParts = [
        'CURRENT STATE SNAPSHOT (JSON):',
        JSON.stringify(snapshot),
    ];
    if (lorebookContext && String(lorebookContext).trim()) {
        userParts.push('', 'ACTIVE LOREBOOK CONTEXT:', String(lorebookContext).trim().slice(0, 2000));
    }
    userParts.push(
        '',
        'RECENT CONTEXT:',
        transcript,
        '',
        'LATEST REPLY TO EXTRACT DELTAS FROM:',
        String(latestAssistantText || '').slice(0, 4000),
    );
    const userPrompt = userParts.join('\n');

    return [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userPrompt },
    ];
}

/**
 * Robustly extracts and parses the Clerk's JSON response (reasoning blocks, fences, prose, trailing commas).
 */
export function parseClerkResponse(rawText) {
    const raw = String(rawText || '').trim();
    if (!raw) return { ok: false, updates: null, parseError: 'Empty Clerk response', raw };
    // Tolerates <think> blocks, several fences, prose around the JSON and trailing commas.
    const { value, error } = extractJsonObject(raw);
    if (!value) {
        return { ok: false, updates: null, parseError: error || 'Clerk response was not a JSON object', raw };
    }
    return {
        ok: true,
        updates: value,
        summary: String(value.summary || '').trim(),
        parseError: null,
        raw,
    };
}

/**
 * Determines whether the automatic post-turn Clerk should trigger on MESSAGE_RECEIVED.
 * Prevents the Clerk from firing on initial character greetings (index 0), alternate greetings,
 * or during chat setup/loading before the user has actually sent a message in the conversation.
 * Manual triggers bypass this check.
 */
export function shouldAutoTriggerClerk({ chat = [], msgIndex = -1, clerkArmed = false } = {}) {
    if (!clerkArmed) return false;
    if (!Array.isArray(chat) || msgIndex <= 0) return false;
    const msg = chat[msgIndex];
    if (!msg || msg.is_user || msg.is_system) return false;
    return chat.slice(0, msgIndex).some(m => m && m.is_user && !m.is_system);
}
