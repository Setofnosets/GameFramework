/**
 * Automatic narrative Player Card — used when the RPG Sheet module is OFF.
 *
 * Design (least invasive): no new store module. The card reuses the rpgSheet store slice, which
 * is always registered and always has a `pc` (and an optional `party`) even while the module is
 * disabled. Only the narrative-safe blocks are read: identity, narrative card sections, statuses
 * and custom meters (`customPools`) — never dice, classes, combat or point allocation.
 *
 *  - Prompt: the composer adds a <Player_Card> candidate built by `projectPlayerCard` — only when
 *    the card actually has content, so a fresh chat sends exactly what it sent before.
 *  - Clerk: `playerCardClerkPart` adds a small "playerCard" key (statuses, sections, poolDeltas);
 *    the host records it on the rpgSheet slice as `{ playerCard: ... }` with source 'clerk'.
 *  - Edits: the HUD "Card" tab records user edits on the rpgSheet slice (`delta.pc`).
 * Switch: config.rpg.autoPlayerCard (missing = on).
 * Pure JS — zero DOM/SillyTavern dependencies.
 */

import { getRuleset } from '../core/rulesets/rulesets.js';
import {
    resolveCardProfile,
    isBlockOn,
    unitPools,
    applyPoolChange,
    formatPoolsLine,
    sheetHeaderParts,
    blockFlags,
} from '../core/entities/card-profiles.js';
import {
    resolveSectionLayout,
    sectionPromptLines,
    aiSectionSpec,
    isEmptySectionValue,
    coerceSectionValue,
    normalizeSectionValues,
} from '../core/entities/card-sections.js';

const IDENTITY_FIELDS = ['gender', 'appearance', 'personality', 'bio'];

/** How much of each part reaches the prompt (the card itself keeps the full text). */
export const CARD_PROMPT_LIMITS = { gender: 40, appearance: 180, personality: 140, bio: 220, section: 240 };

/** The automatic card applies only while the RPG Sheet module is off. */
export function isAutoPlayerCardOn(config) {
    if (!config || config.modules?.rpgSheet) return false;
    return config.rpg?.autoPlayerCard !== false;
}

function activeSchema(config) {
    return getRuleset(config?.rpg?.rulesetId, config?.rpg?.customSchemas);
}

export function playerCardProfile(config, unit) {
    return resolveCardProfile(activeSchema(config), unit, { narrative: true });
}

/** True when the unit has anything worth sending (the name alone does not count). */
export function playerCardHasContent(unit, profile) {
    if (!unit) return false;
    if (isBlockOn(profile, 'identity', 'inject') && IDENTITY_FIELDS.some(f => String(unit[f] || '').trim())) return true;
    if (isBlockOn(profile, 'sections', 'inject') && Object.values(unit.sections || {}).some(v => !isEmptySectionValue(v))) return true;
    if (isBlockOn(profile, 'statuses', 'inject') && (unit.statuses || []).length) return true;
    if (isBlockOn(profile, 'resources', 'inject') && unitPools(unit, profile).length) return true;
    if (isBlockOn(profile, 'hp', 'inject') || isBlockOn(profile, 'willpower', 'inject')) return true; // opted in per character
    return false;
}

/**
 * What helper prompts (Companion, branch resolver) may know about a unit while the RPG Sheet is off:
 * the narrative card only, never the hidden sheet's level, XP, class or combat numbers.
 */
export function narrativeUnitView(config, unit) {
    if (!unit) return null;
    const profile = playerCardProfile(config, unit);
    const view = {};
    if (unit.name) view.name = unit.name;
    if (isBlockOn(profile, 'identity', 'inject')) {
        for (const f of ['species', ...IDENTITY_FIELDS]) {
            const v = String(unit[f] || '').trim();
            if (v) view[f] = v.slice(0, CARD_PROMPT_LIMITS[f] || 60);
        }
    }
    for (const [k, max] of [['hp', 'maxHp'], ['willpower', 'maxWillpower']]) {
        if (isBlockOn(profile, k, 'inject')) view[profile.vitals[k].label] = `${unit[k]}/${unit[max]}`;
    }
    if (isBlockOn(profile, 'sections', 'inject')) {
        const sections = Object.fromEntries(Object.entries(unit.sections || {}).filter(([, v]) => !isEmptySectionValue(v)));
        if (Object.keys(sections).length) view.sections = sections;
    }
    if (isBlockOn(profile, 'statuses', 'inject')) {
        const statuses = (unit.statuses || []).map(statusText).filter(Boolean);
        if (statuses.length) view.statuses = statuses;
    }
    if (isBlockOn(profile, 'resources', 'inject')) {
        const meters = formatPoolsLine(unit, profile);
        if (meters) view.meters = meters;
    }
    return view;
}

function statusText(s) {
    return typeof s === 'string' ? s : `${s?.name || ''}${s?.duration ? ` (${s.duration})` : ''}`;
}

function unitLines(unit, profile, config, { isPc = true, userName = '' } = {}) {
    const flags = blockFlags(profile, 'inject');
    const lines = [];
    const name = isPc && (!unit.name || unit.name === 'Hero') && userName ? userName : (unit.name || 'Hero');
    const { paren, stats } = sheetHeaderParts(unit, profile, flags);
    lines.push(`${isPc ? '' : 'Companion '}${name}${paren ? ` (${paren})` : ''}${stats ? `: ${stats}` : ''}`);
    if (flags.identity) {
        const id = [
            unit.gender ? `Gender: ${String(unit.gender).slice(0, CARD_PROMPT_LIMITS.gender)}` : '',
            unit.appearance ? `Appearance: ${String(unit.appearance).slice(0, CARD_PROMPT_LIMITS.appearance)}` : '',
            unit.personality ? `Personality: ${String(unit.personality).slice(0, CARD_PROMPT_LIMITS.personality)}` : '',
            unit.bio ? `Bio: ${String(unit.bio).slice(0, CARD_PROMPT_LIMITS.bio)}` : '',
        ].filter(Boolean);
        if (id.length) lines.push(`Identity: ${id.join(' | ')}`);
    }
    if (flags.sections) lines.push(...sectionPromptLines(unit, resolveSectionLayout(config, unit), { present: true, maxChars: CARD_PROMPT_LIMITS.section }));
    if (flags.resources) {
        const pools = formatPoolsLine(unit, profile);
        if (pools) lines.push(`Meters: ${pools}`);
    }
    if (flags.statuses && unit.statuses?.length) lines.push(`Status: ${unit.statuses.map(statusText).filter(Boolean).join(', ')}`);
    return lines;
}

/**
 * Prompt projection of the narrative card (PC + party members with content).
 * Returns null when nothing is worth sending.
 */
export function projectPlayerCard(rpgState, { config, userName = '' } = {}) {
    if (!isAutoPlayerCardOn(config) || !rpgState?.pc) return null;
    const out = [];
    const pc = rpgState.pc;
    const pcProfile = playerCardProfile(config, pc);
    if (playerCardHasContent(pc, pcProfile)) out.push(...unitLines(pc, pcProfile, config, { isPc: true, userName }));
    for (const m of Object.values(rpgState.party || {})) {
        const p = playerCardProfile(config, m);
        if (playerCardHasContent(m, p)) out.push(...unitLines(m, p, config, { isPc: false }));
    }
    if (!out.length) return null;
    return {
        fullText: `<Player_Card>\n${out.join('\n')}\n</Player_Card>`,
        compactText: `<Player_Card>${out[0]}</Player_Card>`,
    };
}

/**
 * Clerk schema part + rules for the narrative card, or null when the card is off or empty
 * (set config.rpg.autoPlayerCardClerk = 'always' to let the Clerk start an empty card).
 */
export function playerCardClerkPart(config, rpgState) {
    if (!isAutoPlayerCardOn(config) || !rpgState?.pc) return null;
    const pc = rpgState.pc;
    const profile = playerCardProfile(config, pc);
    const mode = config.rpg?.autoPlayerCardClerk || 'when_filled';
    if (mode === 'off') return null;
    if (mode !== 'always' && !playerCardHasContent(pc, profile)) return null;

    const fields = [];
    const rules = [];
    if (isBlockOn(profile, 'statuses', 'aiUpdate')) {
        fields.push('"statuses": [{ "name": "string", "description": "short cause", "duration": "until rested" }]');
    }
    const layout = resolveSectionLayout(config, pc);
    const spec = isBlockOn(profile, 'sections', 'aiUpdate') ? aiSectionSpec(layout, { mode: 'update' }) : null;
    if (spec?.ids.length) {
        fields.push(`"sections": { ${spec.template} }`);
        rules.push(`- playerCard.sections: add to the player's card only what the story newly reveals about them (send only changed keys; lists replace the old list). Keys: ${spec.guide}.`);
    }
    for (const [k, max] of [['hp', 'maxHp'], ['willpower', 'maxWillpower']]) {
        if (!isBlockOn(profile, k, 'aiUpdate')) continue;
        fields.push(`"${k}": ${Number(pc[k]) || 0}`);
        rules.push(`- playerCard.${k} is the player's "${profile.vitals[k].label}" (0-${Number(pc[max]) || 0}); send the new value only when the story changes it.`);
    }
    const pools = unitPools(pc, profile);
    if (isBlockOn(profile, 'resources', 'aiUpdate') && pools.length) {
        fields.push(`"poolDeltas": [{ "pool": "${pools.map(p => p.id).join('|')}", "delta": 1, "reason": "short cause" }]`);
        rules.push(`- playerCard.poolDeltas: move the player's meters only when the story clearly does (small steps). Meters: ${pools.map(p => `${p.id} = ${p.label} (${p.cur}/${p.max})`).join(', ')}.`);
    }
    if (!fields.length) return null;
    if (isBlockOn(profile, 'statuses', 'aiUpdate')) {
        rules.unshift('- playerCard.statuses replaces the player\'s whole status list: only send it when a lasting condition starts or ends (injured, exhausted, cursed ...), and keep the ones that still apply.');
    }
    const snapshot = {
        name: pc.name,
        ...Object.fromEntries(['hp', 'willpower'].filter(k => isBlockOn(profile, k, 'aiUpdate')).map(k => [profile.vitals[k].label, `${pc[k]}/${pc[k === 'hp' ? 'maxHp' : 'maxWillpower']}`])),
        sections: pc.sections || {},
        statuses: pc.statuses || [],
        ...(pools.length ? { meters: Object.fromEntries(pools.map(p => [p.id, `${p.cur}/${p.max}`])) } : {}),
    };
    return { schemaText: `"playerCard": {\n  ${fields.join(',\n  ')}\n}`, rules, snapshot };
}

/**
 * Reducer for `delta.playerCard` (applied by the rpgSheet module). Honours the narrative
 * profile's aiUpdate switches for Clerk updates; user edits may change anything.
 * Mutates `state`; pushes to `applied` / `notes`.
 */
export function applyPlayerCardDelta(state, change, ctx = {}, applied = [], notes = []) {
    if (!state?.pc || !change || typeof change !== 'object') return;
    const fromPlayer = !ctx?.source || ctx.source === 'user';
    const key = change.unit && change.unit !== 'pc' ? change.unit : 'pc';
    const unit = key === 'pc' ? state.pc : state.party?.[key];
    if (!unit) return;
    const profile = playerCardProfile(ctx.config, unit);
    const can = (id) => fromPlayer || isBlockOn(profile, id, 'aiUpdate');
    const label = key === 'pc' ? 'Card' : `${unit.name || key} card`;

    if (Array.isArray(change.statuses)) {
        if (can('statuses')) {
            unit.statuses = change.statuses
                .filter(s => (typeof s === 'string' ? s.trim() : s?.name))
                .slice(0, 12)
                .map(s => (typeof s === 'string' ? s.trim() : { ...s, name: String(s.name).slice(0, 60) }));
            applied.push(`${label}: statuses`);
        } else notes.push('Ignored card status update (statuses are not AI-updatable).');
    }
    if (change.sections && typeof change.sections === 'object' && !Array.isArray(change.sections)) {
        if (can('sections')) {
            const layout = resolveSectionLayout(ctx.config, unit);
            const byId = new Map(layout.map(e => [e.id, e]));
            const next = { ...(unit.sections || {}) };
            const changed = [];
            for (const [id, v] of Object.entries(change.sections)) {
                const e = byId.get(id);
                if (!e || (!fromPlayer && !e.aiUpdate)) continue;
                const val = coerceSectionValue(e.type, v);
                if (isEmptySectionValue(val) && !fromPlayer) continue; // AI templates echo empty keys
                if (isEmptySectionValue(val)) delete next[id];
                else next[id] = val;
                changed.push(e.label);
            }
            if (changed.length) {
                unit.sections = normalizeSectionValues(next);
                applied.push(`${label}: ${changed.join(', ')}`);
            }
        } else notes.push('Ignored card section update (sections are not AI-updatable).');
    }
    for (const [k, max] of [['hp', 'maxHp'], ['willpower', 'maxWillpower']]) {
        if (change[k] === undefined || !Number.isFinite(Number(change[k]))) continue;
        if (!can(k) || (!fromPlayer && !isBlockOn(profile, k, 'aiUpdate'))) { notes.push(`Ignored card ${profile.vitals[k].label} change.`); continue; }
        const cap = Math.max(1, Number(unit[max]) || 1);
        unit[k] = Math.max(0, Math.min(cap, Math.round(Number(change[k]))));
        applied.push(`${label}: ${profile.vitals[k].label} ${unit[k]}/${cap}`);
    }
    for (const pd of Array.isArray(change.poolDeltas) ? change.poolDeltas : []) {
        if (!can('resources')) { notes.push('Ignored meter change (meters are not AI-updatable).'); break; }
        const res = applyPoolChange(unit, profile, pd);
        if (res.ok) applied.push(`${label}: ${res.pool} ${res.from}→${res.to}/${res.max}`);
        else notes.push(res.error);
    }
}
