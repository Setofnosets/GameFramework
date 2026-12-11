/**
 * Host Class Card Compiler (with validation + 1 retry + cache check + lewd gate),
 * AI-Powered Broad Class Discovery + Relevance-Ranked Lorebook Grounding,
 * AI Ambition Checklist Compiler, Companion Batch Compiler, & AI Ruleset Builder.
 */

import { sendLlmRequest, world_names, loadWorldInfo } from './st.js';
import { parseClerkResponse } from '../modules/clerk-protocol.js';
import {
    buildFallbackClassCard,
    validateCompiledClassCard,
    buildFallbackAmbitionSteps,
    slugifyClass,
} from '../core/class-system/engine.js';
import {
    buildClassCardCompilerMessages,
    buildOfflineLorebookDiscoveries,
    buildAiClassDiscoveryMessages,
    buildAmbitionChecklistMessages,
    scoreLorebookEntries,
} from '../core/class-system/prompts.js';
import {
    buildFallbackRaceCard,
    validateCompiledRaceCard,
    buildFallbackTransformationForm,
    validateCompiledFormCard,
    buildFallbackRaceDiscoveries,
    buildRaceCardCompilerMessages,
    buildFormCompilerMessages,
    buildRaceDiscoveryMessages,
    slugifyRace,
} from '../core/class-system/races.js';
import { indexLoreEntries } from '../modules/lorebook-protocol.js';
import { normalizeCustomRuleset } from '../core/rulesets/rulesets.js';

export function listAvailableLorebooks() {
    return Array.isArray(world_names) ? [...world_names] : [];
}

export async function loadSelectedLorebookEntries(filterNames = [], enabled = true) {
    if (!enabled) return [];
    const names = Array.isArray(filterNames) && filterNames.length
        ? filterNames
        : (Array.isArray(world_names) ? world_names.slice(0, 10) : []);
    const all = [];
    for (const bookName of names) {
        try {
            const data = await loadWorldInfo(bookName);
            if (data?.entries) all.push(...indexLoreEntries(data.entries, bookName, true));
        } catch { /* ignore */ }
    }
    return all;
}

export async function compileClassCard({
    className,
    briefHint = '',
    schema,
    existingCodex = {},
    force = false,
    allowLewdClasses = false,
    lorebookFilter = [],
    lorebooksEnabled = true,
    profileId = '',
    maxTokens = 4000,
}) {
    const cid = slugifyClass(className);
    const cached = existingCodex?.[cid];
    if (!force && cached?.compiled && cached.source === 'compiler') {
        return { ok: true, card: cached, fromCache: true };
    }
    if (!force && cached?.locked) {
        return { ok: true, card: cached, fromCache: true, locked: true };
    }

    try {
        const entries = await loadSelectedLorebookEntries(lorebookFilter, lorebooksEnabled);
        const lorebookText = scoreLorebookEntries(entries, [className, briefHint], 5500);
        const messages = buildClassCardCompilerMessages({
            className: briefHint ? `${className} (${briefHint})` : className,
            schema,
            lorebookText,
        });

        for (let attempt = 0; attempt < 2; attempt++) {
            const raw = await sendLlmRequest({ profileId, messages, maxTokens });
            const parsed = parseClerkResponse(raw);
            if (parsed.ok && parsed.updates) {
                const validated = validateCompiledClassCard(
                    { ...parsed.updates, source: 'compiler' },
                    { className, schema, allowLewdClasses },
                );
                if (validated.ok || attempt === 1) {
                    return { ok: true, card: validated.card, fallback: false };
                }
                messages.push({
                    role: 'user',
                    content: `Fix these validation issues and return ONLY valid JSON: ${validated.errors.join('; ')}`,
                });
            } else if (attempt === 0) {
                messages.push({
                    role: 'user',
                    content: `Previous output was not valid JSON (${parsed.parseError}). Return ONLY a valid JSON Class Card.`,
                });
            }
        }
    } catch { /* fallback below */ }

    const fb = buildFallbackClassCard(className, schema);
    if (briefHint) fb.brief = `${briefHint} — ${fb.brief}`;
    if (!allowLewdClasses) fb.lewdCompatible = false;
    return { ok: true, card: fb, fallback: true };
}

export async function discoverClassesBroadly({
    classState,
    rpgState,
    recentText = '',
    lorebookFilter = [],
    lorebooksEnabled = true,
    allowLewdClasses = false,
    profileId = '',
    maxTokens = 3000,
    useAi = true,
}) {
    const lorebookEntries = await loadSelectedLorebookEntries(lorebookFilter, lorebooksEnabled);
    if (useAi) {
        try {
            const lorebookText = scoreLorebookEntries(
                lorebookEntries,
                [classState?.activeClassName || '', ...Object.values(rpgState?.party || {}).map(m => m.className || '')],
                5000,
            );
            const messages = buildAiClassDiscoveryMessages({
                classState,
                rpgState,
                lorebookText,
                recentText,
                allowLewdClasses,
            });
            const raw = await sendLlmRequest({ profileId, messages, maxTokens });
            const parsed = parseClerkResponse(raw);
            if (parsed.ok && (Array.isArray(parsed.updates?.promotions) || Array.isArray(parsed.updates?.discoverables) || Array.isArray(parsed.updates?.hybrids))) {
                const prom = (parsed.updates.promotions || []).filter(p => p?.name);
                const disc = (parsed.updates.discoverables || []).filter(d => d?.name);
                const hyb = (parsed.updates.hybrids || []).filter(h => h?.name);
                if (prom.length || disc.length || hyb.length) {
                    return { promotions: prom, discoverables: disc, hybrids: hyb, source: 'ai' };
                }
            }
        } catch { /* fall through to offline miner */ }
    }

    const offline = buildOfflineLorebookDiscoveries({
        lorebookEntries,
        rpgState,
        classState,
        allowLewdClasses,
    });
    return { ...offline, source: 'offline' };
}

export async function compileAmbitionChecklist({
    targetName,
    kind = 'discoverable',
    condition = '',
    classState = {},
    lorebookFilter = [],
    lorebooksEnabled = true,
    profileId = '',
    maxTokens = 2500,
}) {
    try {
        const entries = await loadSelectedLorebookEntries(lorebookFilter, lorebooksEnabled);
        const lorebookText = scoreLorebookEntries(entries, [targetName, classState.activeClassName || ''], 3500);
        const messages = buildAmbitionChecklistMessages({ targetName, kind, condition, classState, lorebookText });
        const raw = await sendLlmRequest({ profileId, messages, maxTokens });
        const parsed = parseClerkResponse(raw);
        if (parsed.ok && Array.isArray(parsed.updates?.steps) && parsed.updates.steps.length) {
            const steps = parsed.updates.steps.slice(0, 4).map((s, idx) => ({
                id: String(s.id || `s${idx + 1}`),
                label: String(s.label || `Step ${idx + 1}`).trim(),
                type: s.type === 'mechanical' ? 'mechanical' : 'narrative',
                done: false,
            }));
            return { ok: true, steps, fallback: false };
        }
    } catch { /* fallback below */ }

    return {
        ok: true,
        steps: buildFallbackAmbitionSteps(targetName, kind, condition),
        fallback: true,
    };
}

export async function compilePartyCompanionClasses({
    rpgState = {},
    codex = {},
    schema = null,
    allowLewdClasses = false,
    lorebookFilter = [],
    lorebooksEnabled = true,
    profileId = '',
    maxTokens = 3500,
}) {
    const byClass = new Map();
    for (const m of Object.values(rpgState?.party || {})) {
        if (!m?.className) continue;
        const cid = slugifyClass(m.className);
        if (!byClass.has(cid)) byClass.set(cid, { name: m.className, owners: [] });
        byClass.get(cid).owners.push({ type: 'character', name: m.name });
    }
    const compiled = [];
    for (const [cid, info] of byClass.entries()) {
        if (codex?.[cid]?.compiled && codex[cid].source === 'compiler') continue;
        const res = await compileClassCard({
            className: info.name,
            schema,
            existingCodex: codex,
            allowLewdClasses,
            lorebookFilter,
            lorebooksEnabled,
            profileId,
            maxTokens,
        });
        if (res.ok && res.card) {
            compiled.push({ ...res.card, owners: info.owners });
        }
    }
    return { ok: true, cards: compiled };
}

export async function compileRaceCard({
    raceName,
    schema,
    existingRaces = {},
    force = false,
    allowLewdClasses = false,
    lorebookFilter = [],
    lorebooksEnabled = true,
    profileId = '',
    maxTokens = 3000,
}) {
    const rid = slugifyRace(raceName);
    const cached = existingRaces?.[rid];
    if (!force && cached?.compiled && cached.source === 'compiler') {
        return { ok: true, raceCard: cached, fromCache: true };
    }
    if (!force && cached?.locked) {
        return { ok: true, raceCard: cached, fromCache: true, locked: true };
    }
    try {
        const entries = await loadSelectedLorebookEntries(lorebookFilter, lorebooksEnabled);
        const lorebookText = scoreLorebookEntries(entries, [raceName], 4500);
        const messages = buildRaceCardCompilerMessages({ raceName, schema, lorebookText, allowLewdClasses });
        const raw = await sendLlmRequest({ profileId, messages, maxTokens });
        const parsed = parseClerkResponse(raw);
        if (parsed.ok && parsed.updates) {
            const val = validateCompiledRaceCard({ ...parsed.updates, source: 'compiler' }, { raceName, schema, allowLewdClasses });
            return { ok: true, raceCard: val.raceCard, fallback: false };
        }
    } catch { /* fallback below */ }
    return { ok: true, raceCard: buildFallbackRaceCard(raceName, schema, { allowLewdClasses }), fallback: true };
}

export async function compileTransformationForm({
    formName,
    replaceSkills = false,
    existingForms = {},
    force = false,
    allowLewdClasses = false,
    lorebookFilter = [],
    lorebooksEnabled = true,
    profileId = '',
    maxTokens = 2500,
}) {
    const fid = slugifyRace(formName);
    const cached = existingForms?.[fid];
    if (!force && cached?.compiled && cached.source === 'compiler') {
        return { ok: true, form: cached, fromCache: true };
    }
    if (!force && cached?.locked) {
        return { ok: true, form: cached, fromCache: true, locked: true };
    }
    try {
        const entries = await loadSelectedLorebookEntries(lorebookFilter, lorebooksEnabled);
        const lorebookText = scoreLorebookEntries(entries, [formName], 3500);
        const messages = buildFormCompilerMessages({ formName, replaceSkills, lorebookText, allowLewdClasses });
        const raw = await sendLlmRequest({ profileId, messages, maxTokens });
        const parsed = parseClerkResponse(raw);
        if (parsed.ok && parsed.updates) {
            const val = validateCompiledFormCard({ ...parsed.updates, source: 'compiler' }, { formName, allowLewdClasses });
            return { ok: true, form: val.form, fallback: false };
        }
    } catch { /* fallback below */ }
    return { ok: true, form: buildFallbackTransformationForm(formName, { replaceSkills, allowLewdClasses }), fallback: true };
}

export async function discoverRaceOptions({
    raceName = '',
    recentText = '',
    lorebookFilter = [],
    lorebooksEnabled = true,
    allowLewdClasses = false,
    profileId = '',
    maxTokens = 2500,
    useAi = true,
}) {
    const entries = await loadSelectedLorebookEntries(lorebookFilter, lorebooksEnabled);
    if (useAi) {
        try {
            const lorebookText = scoreLorebookEntries(entries, [raceName], 4000);
            const messages = buildRaceDiscoveryMessages({ raceName, lorebookText, recentText, allowLewdClasses });
            const raw = await sendLlmRequest({ profileId, messages, maxTokens });
            const parsed = parseClerkResponse(raw);
            if (parsed.ok && (Array.isArray(parsed.updates?.evolutions) || Array.isArray(parsed.updates?.transformations))) {
                return {
                    evolutions: (parsed.updates.evolutions || []).filter(e => e?.name),
                    transformations: (parsed.updates.transformations || []).filter(t => t?.name),
                    source: 'ai',
                };
            }
        } catch { /* fallback below */ }
    }
    return { ...buildFallbackRaceDiscoveries({ raceName, lorebookEntries: entries, allowLewdClasses }), source: 'offline' };
}

export async function generateCustomRulesetWithAi({ description, profileId = '', maxTokens = 3000 }) {
    const sys = [
        'You are the GameFramework RPG System Builder. Generate ONLY a valid JSON RpgSystemSchema object:',
        '{ "name": "...", "description": "...", "modifierMode": "d20|direct|percentile|none|custom", "attributes": [{"id":"AGI","label":"Agility","default":6,"min":0,"max":99}], "saves": [{"id":"evade","label":"Evade","statId":"AGI"}], "roles": {"meleeStat":"...","rangedStat":"...","defenseStat":"...","casterStat":"...","hpStat":"...","willpowerStat":"..."}, "skills": ["..."], "derivedFormulas": {"baseAc": "10 + mod.AGI"}, "defenseLabel": "AC", "resources": ["HP","Willpower"], "currencyLabel": "Gold", "sections": {"combatLines":true,"gear":true,"proficiencies":true,"saves":true,"skills":true,"traits":true,"abilities":true,"spells":true,"hitDice":false,"statuses":true} }',
    ].join('\n');

    const raw = await sendLlmRequest({
        profileId,
        maxTokens,
        messages: [
            { role: 'system', content: sys },
            { role: 'user', content: `Design an RPG System Schema for: ${description}` },
        ],
    });
    const parsed = parseClerkResponse(raw);
    if (!parsed.ok) return { ok: false, error: parsed.parseError };
    return { ok: true, schema: normalizeCustomRuleset(parsed.updates) };
}
