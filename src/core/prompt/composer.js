/**
 * Strict Two-Zone Prompt Composer + Prompt & Token X-Ray telemetry.
 *
 * Static Zone  (top, after leading system prompt): stable rules, opt-in Writing Craft & Ban List.
 * Dynamic Zone (bottom, before last user message): <Current_Info>, <Relevant_NPCs>, inline CYOA, Thinking Cap nudge.
 *
 * Main narrator is NEVER asked to emit state/tracker blocks.
 * Pure JS — zero DOM/SillyTavern dependencies.
 */

import { applyContextBudget, estimateTokens } from './budgeter.js';
import { buildCyoaDirective } from './cyoa.js';
import { isXpFreeStory, NO_XP_RULE } from './no-xp.js';
import { knownNameList } from '../entities/names.js';
import { buildDiceDirectives, generateRngQueue } from '../dice/dice.js';
import { getRuleset } from '../rulesets/rulesets.js';
import { projectLoreForPrompt } from '../../modules/lorebook-protocol.js';
import { buildClassSystemContext } from '../class-system/prompts.js';
import { hasFightingPlayer } from '../../modules/rpg-sheet.js';
import { isNarratedCombatOn } from '../../modules/narrated-combat.js';
import { projectPlayerCard } from '../../modules/player-card.js';
import { buildThinkingCapNudge, buildPovReminder, detectPovDrift } from '../../modules/writing-craft.js';
import { DEFEAT_CYOA_NOTE, DEFEAT_CYOA_SLOTS, buildDefeatLock, isDefeatOn } from '../../modules/defeat.js';
import { activeRun, buildAwayNote, buildPlanNote, isPlanBlocked, planScene, withholdPlanFact } from '../../modules/plan-run.js';
import { combatAftermathOrders } from './verdict-orders.js';
import { listRollableSkills } from '../rulesets/skill-check.js';
import { resolveEffectiveBranchConfig, buildNarrativeBranchRubric } from '../decisions/decisions.js';

/**
 * @param {{
 *   config: object,
 *   state: Record<string, any>,
 *   modules: Record<string, any>,
 *   recentText?: string,
 *   userText?: string,
 *   userName?: string,
 *   tokenizer?: (text: string) => number,
 * }} params
 */
export function composePromptZones({
    config,
    state = {},
    modules = {},
    recentText = '',
    userText = '', // the message this reply answers
    userName = '{{user}}',
    tokenizer = null,
    activeLoreEntries = [],
    lorePromptZones = null,
    combatBoardActive = false,
    pendingCombatOutcome = null,
    activeScripts = [],
    pendingScriptEvents = [],
    activeCyoaSlots = null,
    pendingDecisionDirectives = [],
    lastNarratorText = '',
    planAllowed = true, // false when the prompt is not for a narrator reply
}) {
    const enabled = config?.modules || {};
    const staticParts = [];
    const dynamicCandidates = [];
    const breakdown = [];

    // Story plan: its hidden fact leaves the records below, also while a fight keeps the plan quiet.
    const planRun = activeRun(config, state.planning);
    state = withholdPlanFact(state, planRun);

    const defeat = isDefeatOn(config) && state.defeat?.active ? state.defeat : null;
    // Only the aftermath is open to new fights: before it the loss still has to land.
    const defeatBlocksCombat = Boolean(defeat && defeat.phase !== 'aftermath');

    // ── STATIC ZONE (Prompt-Cache Stable) ──────────────────────────────────
    if (enabled.world || enabled.bonds || enabled.npcs || enabled.notebook) {
        const continuityRule = [
            '<GameFramework_Rules>',
            'State tracking is handled externally. Write pure narrative prose only — do NOT output tracker blocks, XML state tags, or JSON updates.',
            'Treat <Current_Info> and <Relevant_NPCs> as canonical continuity for outfits, locations, time, and known facts.',
            '</GameFramework_Rules>',
        ].join('\n');
        staticParts.push({ id: 'core_rules', label: 'Core Continuity Rule', text: continuityRule });
    }

    // Only when nothing uses levels, so RPG, scripted and MVU games keep theirs.
    if (isXpFreeStory(config, state)) {
        staticParts.push({ id: 'no_xp', label: 'No XP or Levels', text: `<Story_Rules>${NO_XP_RULE}</Story_Rules>` });
    }

    if (enabled.writingCraft && config.writingCraft?.enabled && modules.writingCraft?.projectStatic) {
        const wcStatic = modules.writingCraft.projectStatic(config.writingCraft, { userName });
        if (wcStatic) {
            staticParts.push({ id: 'writingCraft', label: 'Writing Craft & Rules', text: wcStatic });
        }
    }

    // Phase 2 Static Zone: Dice Strictness, Active Ruleset, Combat Mode
    const effBranch = resolveEffectiveBranchConfig(config);
    const branchRubric = effBranch.branchesActive ? buildNarrativeBranchRubric(effBranch.branchConfig) : '';
    // RNG queue for prose fights: Narration style on the combat module, or the standalone tracker.
    const narrationQueue = Boolean((config?.combat?.style === 'narration' && enabled.combat) || isNarratedCombatOn(config, { combatBoardActive }));
    // Skills count only while something can roll them: the sheet is on, and dice or decisions are too.
    const checkSkills = (effBranch.diceActive || effBranch.branchesActive) && !combatBoardActive
        ? listRollableSkills({ state, config })
        : [];
    const diceDirs = buildDiceDirectives({
        strictness: effBranch.diceActive ? effBranch.diceStrictness : 'off',
        branchStrictness: effBranch.branchStrictness,
        useQueue: narrationQueue,
        queueText: narrationQueue ? generateRngQueue() : '',
        boardActive: combatBoardActive,
        decisionsBranchMode: effBranch.decisionsBranchMode,
        branchRubric,
        skillChecks: checkSkills.length > 0,
    });
    if (diceDirs.staticText) {
        staticParts.push({ id: 'dice_rules', label: 'Dice & Resolution Rules', text: diceDirs.staticText });
    }
    if (enabled.rpgSheet) {
        const rs = getRuleset(config?.rpg?.rulesetId, config?.rpg?.customSchemas || state.skills?.customRulesets);
        if (rs?.narrationHint) {
            staticParts.push({ id: 'ruleset', label: `Ruleset (${rs.name})`, text: `<Ruleset name="${rs.name}">${rs.narrationHint}</Ruleset>` });
        }
    }
    const fightingAlive = !enabled.rpgSheet || hasFightingPlayer(state.rpgSheet);
    if (enabled.combat && fightingAlive && !defeatBlocksCombat) {
        const style = config?.combat?.style || 'tactical';
        const modeHint = style === 'tactical'
            ? 'Tactical Grid Combat is enabled. Call StartTacticalCombat when concrete hostilities begin; never adjudicate grid combat math in prose.'
            : style === 'traditional'
                ? 'Traditional Turn-Based Combat is enabled. Call StartTraditionalCombat when concrete hostilities begin.'
                : 'Narration Combat is enabled. Honor [RNG_QUEUE] and RPG Sheet stats strictly.';
        const lewdHint = config?.combat?.lewdEnabled
            ? (config.combat.lewdTriggerMode === 'always'
                ? ' Opt-in Lewd Combat is active (trigger: always) — call StartLewdCombat when intimate contests begin.'
                : ' Opt-in Lewd Combat is active (trigger: competitions only) — only call StartLewdCombat for explicit stakes/winner contests.')
            : '';
        staticParts.push({ id: 'combat_rules', label: 'Combat Mode Rules', text: `<Combat_Rules>${modeHint}${lewdHint}</Combat_Rules>` });
    }
    if (enabled.scripting && activeScripts.length) {
        const gmLines = activeScripts.map(s => s.gmPrompt).filter(Boolean);
        if (gmLines.length) {
            staticParts.push({ id: 'script_rules', label: 'Active Card Scripts Rules', text: `<Script_Rules>\n${gmLines.join('\n')}\n</Script_Rules>` });
        }
    }
    if (config?.scripts?.mvuCoexistence) {
        staticParts.push({
            id: 'mvu_coexistence',
            label: 'MVU Coexistence Shim',
            text: '<MVU_Coexistence>Preserve external MVU <gametxt> and <UpdateVariable> response structure when required by this card.</MVU_Coexistence>',
        });
    }

    if (enabled.lorebookAgent && lorePromptZones?.staticText && config?.lorebook?.anchorPlacement !== 'dynamic') {
        const anchorPart = {
            id: 'lorebook_anchors',
            label: 'Active Lorebook (Scene Anchors)',
            text: lorePromptZones.staticText,
        };
        if (config?.lorebook?.anchorPlacement === 'static_head') {
            staticParts.unshift(anchorPart);
        } else {
            staticParts.push(anchorPart);
        }
    }

    for (const part of staticParts) {
        breakdown.push({
            id: part.id,
            label: part.label,
            zone: 'static',
            tokens: estimateTokens(part.text, tokenizer),
            status: 'included',
            reason: 'Cached static zone',
        });
    }

    // ── DYNAMIC ZONE (Volatile Per-Turn) ───────────────────────────────────
    const presentNames = [];
    const nameSources = [];
    if (enabled.world && state.world?.cast) {
        for (const c of Object.values(state.world.cast)) {
            nameSources.push({ name: c.name, aliases: c.aliases, seen: c.lastSeenSeq || 0 });
            if (c.presence === 'present' || c.presence === 'remote') presentNames.push(c.name);
        }
    }
    if (enabled.bonds && state.bonds?.characters) {
        for (const c of Object.values(state.bonds.characters)) {
            nameSources.push({ name: c.name, aliases: c.aliases, seen: c.lastChangedSeq || 0 });
        }
    }
    if (enabled.npcs && state.npcs?.records) {
        for (const n of Object.values(state.npcs.records)) {
            nameSources.push({ name: n.name, aliases: n.aliases || [], seen: n.lastSeenSeq || 0 });
        }
    }

    const knownNames = knownNameList(nameSources, { first: presentNames, cap: 30 });
    if (knownNames.length > 0) {
        const text = `<Known_Names>${knownNames.join(', ')}</Known_Names>`;
        dynamicCandidates.push({
            id: 'known_names',
            label: 'Known Names',
            priority: 9,
            required: true,
            fullText: text,
        });
    }

    const projCtx = { config, recentText, userName, presentNames };
    let sentBondKeys = [];

    if (enabled.world && modules.world?.projectForPrompt && state.world) {
        const p = modules.world.projectForPrompt(state.world, projCtx);
        if (p?.fullText) {
            dynamicCandidates.push({
                id: 'world',
                label: 'World State & Outfits',
                priority: 10,
                required: true,
                ...p,
            });
        }
    }

    if (enabled.notebook && modules.notebook?.projectForPrompt && state.notebook) {
        const p = modules.notebook.projectForPrompt(state.notebook, projCtx);
        if (p?.fullText) {
            dynamicCandidates.push({ id: 'notebook', label: "Author's Notebook", priority: 7, ...p });
        }
    }

    if (enabled.bonds && modules.bonds?.projectForPrompt && state.bonds) {
        const p = modules.bonds.projectForPrompt(state.bonds, projCtx);
        if (p?.sentKeys) sentBondKeys = p.sentKeys;
        if (p?.fullText) {
            dynamicCandidates.push({ id: 'bonds', label: 'Bonds', priority: 6, ...p });
        }
    }

    if (enabled.customTrackers && modules.customTrackers?.projectForPrompt && state.customTrackers) {
        const p = modules.customTrackers.projectForPrompt(state.customTrackers, projCtx);
        if (p?.fullText) {
            dynamicCandidates.push({ id: 'customTrackers', label: 'Custom Trackers', priority: 6, ...p });
        }
    }

    if (enabled.chatter && modules.chatter?.projectForPrompt && state.chatter) {
        const p = modules.chatter.projectForPrompt(state.chatter, projCtx);
        if (p?.fullText) {
            dynamicCandidates.push({ id: 'chatter', label: 'NPC Inner Chatter', priority: 3, ...p });
        }
    }

    if (enabled.npcs && modules.npcs?.projectForPrompt && state.npcs) {
        const p = modules.npcs.projectForPrompt(state.npcs, projCtx);
        if (p?.fullText) {
            const { colorText, ...npcPart } = p;
            dynamicCandidates.push({ id: 'npcs', label: 'Relevant NPCs', priority: 8, ...npcPart });
            if (colorText && planAllowed) {
                dynamicCandidates.push({ id: 'dialogue_colors', label: 'Dialogue Colors', priority: 9, required: true, fullText: colorText });
            }
        }
    }

    // Phase 2 Dynamic Zone modules
    if (enabled.rpgSheet && modules.rpgSheet?.projectForPrompt && state.rpgSheet) {
        const activeSchema = getRuleset(config?.rpg?.rulesetId, config?.rpg?.customSchemas);
        const p = modules.rpgSheet.projectForPrompt(state.rpgSheet, { ...projCtx, schema: activeSchema });
        if (p?.fullText) dynamicCandidates.push({ id: 'rpgSheet', label: 'RPG Sheet & Quests', priority: 9, ...p });
    }
    // Automatic narrative player card while the RPG Sheet is off (sent only once it has content).
    if (!enabled.rpgSheet && state.rpgSheet) {
        const p = projectPlayerCard(state.rpgSheet, projCtx);
        if (p?.fullText) dynamicCandidates.push({ id: 'playerCard', label: 'Player Card', priority: 8, ...p });
    }
    if (enabled.classSystem && state.classSystem?.state) {
        const csCtx = buildClassSystemContext({
            classState: state.classSystem.state,
            codex: state.classSystem.codex,
            races: state.skills?.races || {},
            forms: state.skills?.forms || {},
            config,
            presentNames,
            recentNarrative: recentText,
        });
        if (csCtx.staticText) {
            staticParts.push({ id: 'class_rules', label: 'Dynamic Class Rules', text: csCtx.staticText });
        }
        if (csCtx.dynamicText) {
            dynamicCandidates.push({ id: 'classSystem', label: 'Dynamic Class Context', priority: 8, fullText: csCtx.dynamicText });
        }
    }
    if (enabled.economy && modules.economy?.projectForPrompt && state.economy) {
        const p = modules.economy.projectForPrompt(state.economy, projCtx);
        if (p?.fullText) dynamicCandidates.push({ id: 'economy', label: 'Inventory & Actions', priority: 7, ...p });
    }
    if (modules.narratedCombat?.projectForPrompt && state.narratedCombat && isNarratedCombatOn(config, { combatBoardActive })) {
        const rs = getRuleset(config?.rpg?.rulesetId, config?.rpg?.customSchemas);
        const p = modules.narratedCombat.projectForPrompt(state.narratedCombat, { ...projCtx, defenseLabel: rs?.defenseLabel });
        if (p?.fullText) dynamicCandidates.push({ id: 'narratedCombat', label: 'Narrated Combat', priority: 9, ...p });
    }
    if (enabled.factions && modules.factions?.projectForPrompt && state.factions) {
        const p = modules.factions.projectForPrompt(state.factions, projCtx);
        if (p?.fullText) dynamicCandidates.push({ id: 'factions', label: 'Factions & Heat', priority: 5, ...p });
    }
    if (enabled.worldProgression && modules.worldProgression?.projectForPrompt && state.worldProgression) {
        const p = modules.worldProgression.projectForPrompt(state.worldProgression, projCtx);
        if (p?.fullText) dynamicCandidates.push({ id: 'worldProgression', label: 'World Progression', priority: 6, ...p });
    }
    if (enabled.lorebookAgent) {
        if (lorePromptZones?.dynamicFullText) {
            dynamicCandidates.push({
                id: 'lorebookAgent',
                label: 'Active Lorebook',
                priority: 7,
                fullText: lorePromptZones.dynamicFullText,
                compactText: lorePromptZones.dynamicCompactText,
                minimalText: lorePromptZones.dynamicMinimalText,
            });
        } else if (!lorePromptZones && activeLoreEntries?.length) {
            const p = projectLoreForPrompt(activeLoreEntries);
            if (p?.fullText) dynamicCandidates.push({ id: 'lorebookAgent', label: 'Active Lorebook', priority: 7, ...p });
        }
    }
    if (enabled.dungeonMaps && modules.maps?.projectForPrompt && state.maps) {
        const p = modules.maps.projectForPrompt(state.maps);
        if (p?.fullText) dynamicCandidates.push({ id: 'dungeonMaps', label: 'Dungeon Reality', priority: 8, ...p });
    }
    if (enabled.scripting && modules.scripts?.projectForPrompt && state.scripts) {
        const p = modules.scripts.projectForPrompt(state.scripts, { ...projCtx, activeScripts });
        if (p?.fullText) dynamicCandidates.push({ id: 'scripts', label: 'Card Script State', priority: 9, ...p });
    }
    if (enabled.scripting && pendingScriptEvents?.length) {
        dynamicCandidates.push({
            id: 'script_events',
            label: 'Script Events',
            priority: 10,
            required: true,
            fullText: `[SCRIPT_EVENT]\n${pendingScriptEvents.join('\n')}\n[/SCRIPT_EVENT]`,
        });
    }
    if (diceDirs.dynamicText) {
        dynamicCandidates.push({ id: 'dice_queue', label: 'RNG Queue / Override', priority: 10, required: true, fullText: diceDirs.dynamicText });
    }
    if (pendingCombatOutcome?.narratorSummary) {
        dynamicCandidates.push({
            id: 'combat_outcome',
            label: 'Combat Outcome Handoff',
            priority: 10,
            required: true,
            fullText: `<Combat_Outcome>${pendingCombatOutcome.narratorSummary}\n${combatAftermathOrders(pendingCombatOutcome.outcome)}</Combat_Outcome>`,
        });
    }

    if (Array.isArray(pendingDecisionDirectives) && pendingDecisionDirectives.length) {
        dynamicCandidates.push({
            id: 'decision_directives',
            label: 'Decision Directives',
            priority: 10,
            required: true,
            fullText: pendingDecisionDirectives.join('\n'),
        });
    }

    if (enabled.cyoa && defeat?.phase !== 'ended') {
        const cyoaText = defeat
            ? buildCyoaDirective(config.cyoa, DEFEAT_CYOA_SLOTS, DEFEAT_CYOA_NOTE, checkSkills)
            : buildCyoaDirective(config.cyoa, activeCyoaSlots, '', checkSkills);
        if (cyoaText) {
            dynamicCandidates.push({
                id: 'cyoa',
                label: 'Inline CYOA Directive',
                priority: 9,
                required: true,
                fullText: cyoaText,
            });
        }
    }

    const thinkingCapNudge = enabled.writingCraft ? buildThinkingCapNudge(config) : '';
    if (thinkingCapNudge) {
        breakdown.push({
            id: 'thinking_cap',
            label: 'Thinking Cap Nudge',
            zone: 'dynamic',
            tokens: estimateTokens(thinkingCapNudge, tokenizer),
            status: 'included',
            reason: 'Appended to the end of the dynamic zone',
        });
    }

    // Story plan: outside the budget, so a hint is never trimmed away, and well before the end, so it stays light.
    const planNote = planAllowed && !isPlanBlocked({ config, state, combatBoardActive, pendingCombatOutcome })
        ? buildPlanNote(planRun, { scene: planScene(config, state), recentText, userText, userName }) || buildAwayNote(config, state.planning, { userName })
        : null;
    if (planNote?.text) {
        breakdown.push({
            id: 'story_plan',
            label: 'Story Plan',
            zone: 'dynamic',
            tokens: estimateTokens(planNote.text, tokenizer),
            status: 'included',
            reason: 'One small step of the running story plan',
        });
    }

    // Defeat State: outside the budget and near the end, so a loss is never trimmed away or outweighed.
    const defeatLock = buildDefeatLock(defeat, { userName });
    if (defeatLock) {
        breakdown.push({
            id: 'defeat_state',
            label: 'Defeat State',
            zone: 'dynamic',
            tokens: estimateTokens(defeatLock, tokenizer),
            status: 'included',
            reason: 'Holds the loss until the story earns a way out',
        });
    }

    // POV Lock: a short per-turn reminder placed last, right before the latest user message,
    // so the configured POV wins over the card's first message and earlier third-person replies.
    let povLock = '';
    let povDrift = null;
    const povRaw = config?.writingCraft?.storyConfig?.pov;
    if (enabled.writingCraft && config.writingCraft?.enabled && String(povRaw || '').trim()) {
        povDrift = lastNarratorText ? detectPovDrift(lastNarratorText, povRaw, { userName }) : null;
        povLock = buildPovReminder(povRaw, { userName, drift: povDrift });
        breakdown.push({
            id: 'pov_lock',
            label: 'POV Lock',
            zone: 'dynamic',
            tokens: estimateTokens(povLock, tokenizer),
            status: 'included',
            reason: povDrift?.drifted ? `Drift correction: ${povDrift.reason}` : 'Per-turn POV reminder',
        });
    }

    const staticText = staticParts.map(p => p.text).join('\n\n');
    const staticTokens = estimateTokens(staticText, tokenizer);
    const totalBudget = Number(config?.tokenBudget) || 1600;
    const dynamicBudget = Math.max(150, totalBudget - staticTokens);

    const budgeted = applyContextBudget(dynamicCandidates, dynamicBudget, tokenizer);

    for (const item of budgeted.items) {
        breakdown.push({
            id: item.id,
            label: item.label,
            zone: 'dynamic',
            tokens: item.tokens,
            status: item.activeTier === 'full' ? 'included' : item.activeTier,
            reason: item.reason,
        });
    }

    const infoBlocks = budgeted.included
        .filter(x => !['npcs', 'dialogue_colors', 'cyoa', 'thinking_cap'].includes(x.id))
        .map(x => x.activeText);
    const otherDynamic = budgeted.included
        .filter(x => ['npcs', 'dialogue_colors', 'cyoa', 'thinking_cap'].includes(x.id))
        .map(x => x.activeText);

    const dynamicSections = [];
    if (infoBlocks.length) {
        dynamicSections.push(`<Current_Info>\n${infoBlocks.join('\n\n')}\n</Current_Info>`);
    }
    if (planNote?.text) dynamicSections.push(planNote.text);
    if (otherDynamic.length) {
        dynamicSections.push(...otherDynamic);
    }
    if (thinkingCapNudge) dynamicSections.push(thinkingCapNudge);
    if (defeatLock) dynamicSections.push(defeatLock);
    if (povLock) dynamicSections.push(povLock);

    const dynamicText = dynamicSections.join('\n\n');
    const dynamicTokens = estimateTokens(dynamicText, tokenizer);

    return {
        staticText,
        dynamicText,
        thinkingCapNudge,
        povDrift,
        sentBondKeys,
        planNote,
        xray: {
            spoiler: planNote?.text || '', // the part of dynamicText to hide until the player asks for it
            staticTokens,
            dynamicTokens,
            totalTokens: staticTokens + dynamicTokens,
            budget: totalBudget,
            breakdown,
            staticText,
            dynamicText,
            at: Date.now(),
        },
    };
}
