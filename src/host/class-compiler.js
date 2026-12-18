/**
 * Host Class Card Compiler (with validation + 1 retry + cache check + lewd gate),
 * AI-Powered Broad Class Discovery + Relevance-Ranked Lorebook Grounding,
 * AI Ambition Checklist Compiler, Companion Batch Compiler, & AI Ruleset Builder.
 */

import { sendLlmRequest, world_names, loadWorldInfo } from './st.js';
import * as st from './st.js';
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
    validateRaceDiscoveryOutput,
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

/** Reads an optional SillyTavern export without throwing when this version (or a test mock) lacks it. */
function stOptional(getter) {
    try { return getter(); } catch { return undefined; }
}

/**
 * Lorebooks active for the current chat, in SillyTavern's own order of relevance:
 * the character's primary book, its extra books, the chat book, then globally selected books.
 */
export function resolveActiveLorebookNames({
    character = null,
    charLore = [],
    chatBook = '',
    globalBooks = [],
    available = [],
} = {}) {
    const names = [];
    const add = (n) => { const v = String(n || '').trim(); if (v && !names.includes(v)) names.push(v); };
    add(character?.data?.extensions?.world);
    const avatar = String(character?.avatar || '');
    const stem = avatar.replace(/\.[^.]+$/, '');
    const lore = (Array.isArray(charLore) ? charLore : []).find(x => x && (x.name === avatar || x.name === stem));
    for (const b of lore?.extraBooks || []) add(b);
    add(chatBook);
    for (const b of Array.isArray(globalBooks) ? globalBooks : []) add(b);
    const known = new Set(Array.isArray(available) ? available : []);
    return known.size ? names.filter(n => known.has(n)) : names;
}

/** V2 character cards can embed a lorebook (`character_book`) that never becomes a World Info file. */
export function indexEmbeddedCharacterBook(character) {
    const book = character?.data?.character_book;
    if (!book?.entries) return [];
    const entries = (Array.isArray(book.entries) ? book.entries : Object.values(book.entries)).map((e, idx) => ({
        uid: e.id ?? idx,
        key: Array.isArray(e.keys) ? e.keys : (Array.isArray(e.key) ? e.key : []),
        comment: e.comment || e.name || '',
        content: e.content || '',
        disable: e.enabled === false || Boolean(e.disable),
    }));
    return indexLoreEntries(entries, book.name || `${character.name || 'Character'} (embedded)`, true);
}

function currentLorebookContext() {
    const ctx = stOptional(() => st.getContext?.()) || {};
    const character = ctx.characters?.[ctx.characterId] || null;
    const wi = stOptional(() => st.worldInfoModule) || {};
    const metaKey = stOptional(() => wi.METADATA_KEY) || 'world_info';
    const chatMeta = ctx.chatMetadata || stOptional(() => st.chat_metadata) || {};
    return {
        character,
        charLore: stOptional(() => wi.world_info?.charLore) || [],
        chatBook: chatMeta?.[metaKey] || '',
        globalBooks: stOptional(() => wi.selected_world_info) || [],
        available: Array.isArray(world_names) ? world_names : [],
    };
}

/**
 * Entries used to ground class/skill/race compiles. With a lorebook filter, exactly those books.
 * Without one ("All"), the chat's active books come first (character, chat, global), then other
 * books, plus a character card's embedded lorebook. Previously "All" meant the first 10 books
 * alphabetically, which usually skipped the books the chat actually uses.
 */
export async function loadSelectedLorebookEntries(filterNames = [], enabled = true, { maxOtherBooks = 10 } = {}) {
    if (!enabled) return [];
    const explicit = Array.isArray(filterNames) && filterNames.length;
    const ctx = explicit ? null : currentLorebookContext();
    const active = explicit ? [] : resolveActiveLorebookNames(ctx);
    const others = explicit ? [] : (ctx.available || []).filter(n => !active.includes(n)).slice(0, maxOtherBooks);
    const names = explicit ? filterNames : [...active, ...others];
    const all = [];
    for (const bookName of names) {
        try {
            const data = await loadWorldInfo(bookName);
            if (data?.entries) all.push(...indexLoreEntries(data.entries, bookName, true));
        } catch { /* ignore */ }
    }
    if (!explicit) all.push(...indexEmbeddedCharacterBook(ctx.character));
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
    grounding = '',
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
        const lorebookText = joinGrounding(scoreLorebookEntries(entries, [className, briefHint], 5500), grounding);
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
    grounding = '',
}) {
    const lorebookEntries = await loadSelectedLorebookEntries(lorebookFilter, lorebooksEnabled);
    if (useAi) {
        try {
            const lorebookText = joinGrounding(scoreLorebookEntries(
                lorebookEntries,
                [classState?.activeClassName || '', ...Object.values(rpgState?.party || {}).map(m => m.className || '')],
                5000,
            ), grounding);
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
    grounding = '',
    profileId = '',
    maxTokens = 2500,
}) {
    try {
        const entries = await loadSelectedLorebookEntries(lorebookFilter, lorebooksEnabled);
        const lorebookText = joinGrounding(scoreLorebookEntries(entries, [targetName, classState.activeClassName || ''], 3500), grounding);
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
    groundingFor = null,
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
        let grounding = '';
        try {
            grounding = groundingFor ? ((await groundingFor(info.name, info.owners.map(o => o.name)))?.text || '') : '';
        } catch { /* optional */ }
        const res = await compileClassCard({
            className: info.name,
            grounding,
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

/**
 * Runs one compiler request with a single repair retry. Never throws.
 * @returns {Promise<{ ok: true, result: object, warnings: string[] } | { ok: false, reason: string }>}
 */
async function runValidatedCompiler({ label, profileId, messages, maxTokens, validate }) {
    const reasons = [];
    const convo = [...messages];
    for (let attempt = 0; attempt < 2; attempt++) {
        let raw;
        try {
            raw = await sendLlmRequest({ profileId, messages: convo, maxTokens });
        } catch (err) {
            reasons.push(`request failed: ${err?.message || err}`);
            break; // connection problems won't fix themselves on an immediate retry
        }
        const parsed = parseClerkResponse(raw);
        if (!parsed.ok || !parsed.updates) {
            reasons.push(`unreadable reply (${parsed.parseError || 'no JSON object'})`);
            convo.push({ role: 'user', content: 'Your previous reply was not a valid JSON object. Reply again with ONLY the JSON object, no commentary or markdown.' });
            continue;
        }
        let val;
        try {
            val = validate(parsed.updates);
        } catch (err) {
            reasons.push(`validation error: ${err?.message || err}`);
            break;
        }
        if (val.ok) return { ok: true, result: val, warnings: val.warnings || [] };
        reasons.push((val.errors || []).join('; ') || 'reply failed validation');
        convo.push({ role: 'user', content: `Fix these problems and reply with ONLY the corrected JSON object: ${(val.errors || []).join('; ')}` });
    }
    const reason = reasons.join(' → ') || 'unknown error';
    console.warn(`[GameFramework] ${label} fell back to a placeholder: ${reason}`);
    return { ok: false, reason };
}

function joinGrounding(lorebookText = '', grounding = '') {
    return [grounding, lorebookText].map(t => String(t || '').trim()).filter(Boolean).join('\n\n');
}

export async function compileRaceCard({
    raceName,
    schema,
    existingRaces = {},
    force = false,
    allowLewdClasses = false,
    lorebookFilter = [],
    lorebooksEnabled = true,
    grounding = '',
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
    let lorebookText = '';
    try {
        const entries = await loadSelectedLorebookEntries(lorebookFilter, lorebooksEnabled);
        lorebookText = scoreLorebookEntries(entries, [raceName], 4500, { strict: true });
    } catch { /* lorebooks are optional context */ }
    const messages = buildRaceCardCompilerMessages({ raceName, schema, lorebookText: joinGrounding(lorebookText, grounding), allowLewdClasses });
    const run = await runValidatedCompiler({
        label: `Race Card "${raceName}"`,
        profileId,
        messages,
        maxTokens,
        validate: (doc) => validateCompiledRaceCard(doc, { raceName, schema, allowLewdClasses }),
    });
    if (run.ok) return { ok: true, raceCard: run.result.raceCard, fallback: false, warnings: run.warnings };
    return { ok: true, raceCard: buildFallbackRaceCard(raceName, schema, { allowLewdClasses }), fallback: true, reason: run.reason };
}

export async function compileTransformationForm({
    formName,
    replaceSkills = false,
    existingForms = {},
    force = false,
    allowLewdClasses = false,
    lorebookFilter = [],
    lorebooksEnabled = true,
    grounding = '',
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
    let lorebookText = '';
    try {
        const entries = await loadSelectedLorebookEntries(lorebookFilter, lorebooksEnabled);
        lorebookText = scoreLorebookEntries(entries, [formName], 3500, { strict: true });
    } catch { /* optional */ }
    const messages = buildFormCompilerMessages({ formName, replaceSkills, lorebookText: joinGrounding(lorebookText, grounding), allowLewdClasses });
    const run = await runValidatedCompiler({
        label: `Form "${formName}"`,
        profileId,
        messages,
        maxTokens,
        validate: (doc) => validateCompiledFormCard(doc, { formName, replaceSkills, allowLewdClasses }),
    });
    if (run.ok) return { ok: true, form: run.result.form, fallback: false, warnings: run.warnings };
    return { ok: true, form: buildFallbackTransformationForm(formName, { replaceSkills, allowLewdClasses }), fallback: true, reason: run.reason };
}

export async function discoverRaceOptions({
    raceName = '',
    recentText = '',
    lorebookFilter = [],
    lorebooksEnabled = true,
    grounding = '',
    allowLewdClasses = false,
    profileId = '',
    maxTokens = 2500,
    useAi = true,
}) {
    let entries = [];
    try {
        entries = await loadSelectedLorebookEntries(lorebookFilter, lorebooksEnabled);
    } catch { /* optional */ }
    let reason = useAi ? '' : 'AI discovery disabled';
    if (useAi) {
        const lorebookText = scoreLorebookEntries(entries, [raceName], 4000, { strict: true });
        const messages = buildRaceDiscoveryMessages({ raceName, lorebookText: joinGrounding(lorebookText, grounding), recentText, allowLewdClasses });
        const run = await runValidatedCompiler({
            label: `Lineage discovery for "${raceName}"`,
            profileId,
            messages,
            maxTokens,
            validate: (doc) => validateRaceDiscoveryOutput(doc, { allowLewdClasses }),
        });
        if (run.ok) {
            return { evolutions: run.result.evolutions, transformations: run.result.transformations, source: 'ai' };
        }
        reason = run.reason;
    }
    return { ...buildFallbackRaceDiscoveries({ raceName, lorebookEntries: entries, allowLewdClasses }), source: 'offline', reason };
}

/** Teaches the AI ruleset generator the optional `advancement` block (see core/rulesets/advancement.js). */
const ADVANCEMENT_GENERATOR_HINT = [
    'advancement is optional (how characters grow): include it when the description says how leveling works (XP table, milestones, skill-based/classless, cultivation realms, level cap). Shape:',
    '"advancement": { "mode": "xp_levels|milestone|skill_based|none", "xpLabel": "XP", "levelLabel": "Level", "currencyLabel": "IP", "startLevel": 1, "levelCap": 20, "curve": { "type": "table|formula|geometric", "table": [300, 900, 2700], "formula": "round(100 * pow(level, 1.5))", "base": 100, "multiplier": 1.5 }, "counting": "cumulative|reset", "levelUp": "confirm|auto", "tiers": [{ "name": "Heroic", "from": 1, "to": 4 }], "grants": { "hpPerLevel": "hitDie + mod.CON", "willpowerPerLevel": "", "profBonus": "2 + floor((level - 1) / 4)" }, "xp": { "sizeUnit": "percent|absolute", "pacing": "slow|normal|fast", "sources": { "clerk": true, "combat": true, "quests": true, "bench": true } }, "partyXp": "shared|split|pc_only|off", "skillGrowth": { "currency": false, "byUse": false, "resolution": "auto|confirm|roll", "speed": 1, "maxRank": "" }, "effectiveLevel": "" }',
    'table = cumulative XP to reach level 2, 3, ...; formula = XP needed to go from `level` to the next; geometric = base x multiplier per level. Formulas may use level, stat ids, mod.<STAT>, hitDie (class hit die average) and pow/min/max/floor/ceil/round/clamp. For skill_based systems set skillGrowth.currency (XP becomes a spendable currency; give progression pools "source": "currency") and/or skillGrowth.byUse (skills improve when used), and effectiveLevel (e.g. "1 + floor(totalRanks / 4)"). Omit fields you do not need.',
].join('\n');

export async function generateCustomRulesetWithAi({ description, profileId = '', maxTokens = 3000 }) {
    const sys = [
        'You are the GameFramework RPG System Builder. Generate ONLY a valid JSON RpgSystemSchema object:',
        '{ "name": "...", "description": "...", "modifierMode": "d20|direct|percentile|none|custom", "attributes": [{"id":"AGI","label":"Agility","default":6,"min":0,"max":99}], "saves": [{"id":"evade","label":"Evade","statId":"AGI"}], "roles": {"meleeStat":"...","rangedStat":"...","defenseStat":"...","casterStat":"...","hpStat":"...","willpowerStat":"..."}, "skills": ["..."], "derivedFormulas": {"baseAc": "10 + mod.AGI"}, "defenseLabel": "AC", "resources": ["HP","Willpower"], "currencyLabel": "Gold", "sections": {"combatLines":true,"gear":true,"proficiencies":true,"saves":true,"skills":true,"traits":true,"abilities":true,"spells":true,"hitDice":false,"statuses":true}, "progression": {"enabled": false, "respec": false, "aiBonusAwards": false, "pools": [{"id":"attr","label":"Attribute Points","target":"attributes","perLevel":"2","everyNLevels":1,"atCreation":0,"cost":"1","maxPerLevel":null},{"id":"skill","label":"Skill Ranks","target":"skills","perLevel":"2 + mod.INT","cost":"1","maxRank":"level + 3","trainCost":1}]} }',
        'progression is optional: include it only when the description mentions leveling, stat/skill points, point-buy or growth. Set "enabled": true in that case. perLevel, cost and maxRank are formulas using level, stat ids, mod.<STAT> and (cost only) val = current score or bought ranks.',
        ADVANCEMENT_GENERATOR_HINT,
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
