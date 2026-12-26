/**
 * Unified Two-Tier Script Engine Orchestrator.
 * Runs Tier 2 (JS / Python) hooks + Tier 1 (Declarative Schema, Formulas, EventPacks)
 * across onBeforeGenerate, onToolCall, and onAfterGenerate with TurnLedger deduplication.
 * Pure JS — zero DOM/SillyTavern dependencies.
 */

import { deepClone } from '../store/json-patch.js';
import {
    validateStatData,
    applyComputedFormulas,
    evaluateEventPacks,
} from './declarative-engine.js';
import { getScriptTrackers, parseCommandInvocation, sanitizePortraitUrl, sanitizeTrackerTag } from './script-schema.js';
import { runJsHook } from './runner-js.js';
import { runPythonHook } from './runner-python.js';

function hostCtx({ character = '', user = '' } = {}) {
    return { character: { name: character }, characterName: character, user: { name: user } };
}

/**
 * Builds a compact, read-only snapshot of GameFramework's host state (RPG sheet, economy, world)
 * for card scripts to inspect without mutating host modules directly.
 * Pure JS — zero DOM/SillyTavern dependencies.
 */
export function buildHostStateSnapshot({ world = null, rpgSheet = null, economy = null, names = {}, decisions = null, persona = null } = {}) {
    const pc = rpgSheet?.pc && typeof rpgSheet.pc === 'object' ? rpgSheet.pc : {};
    const sex = String(pc.sex || '').trim();
    const gender = String(pc.gender || '').trim();
    const sexGenderText = `${sex} ${gender}`.trim();
    const isFemale = sexGenderText
        ? /\b(female|woman|girl|she|her|f)\b/i.test(sexGenderText)
        : null;

    const rawLevel = pc.level;
    const level = (rawLevel !== undefined && rawLevel !== null && rawLevel !== '' && Number.isFinite(Number(rawLevel)))
        ? Number(rawLevel)
        : null;

    let gold = null;
    const curr = economy?.currency && typeof economy.currency === 'object' ? economy.currency : null;
    if (curr) {
        if (Number.isFinite(Number(curr.gold))) gold = Number(curr.gold);
        else if (Number.isFinite(Number(curr.gp))) gold = Number(curr.gp);
        else {
            const firstNum = Object.values(curr).find(v => v !== '' && v !== null && Number.isFinite(Number(v)));
            if (firstNum !== undefined) gold = Number(firstNum);
        }
    }

    const items = Array.isArray(economy?.items)
        ? economy.items
            .filter(i => i && (i.id || i.name))
            .map(i => ({
                id: String(i.id || ''),
                name: String(i.name || ''),
                qty: Number.isFinite(Number(i.qty)) ? Number(i.qty) : 1,
                equipped: Boolean(i.equipped),
            }))
        : [];

    const presentNames = [];
    if (world?.cast && typeof world.cast === 'object') {
        for (const c of Object.values(world.cast)) {
            if (c && (c.presence === 'present' || c.presence === 'remote') && c.name) {
                presentNames.push(String(c.name));
            }
        }
    }

    return {
        player: {
            name: String(pc.name || persona?.name || names?.user || ''),
            level,
            sex,
            gender,
            isFemale,
            species: String(pc.species || ''),
            className: String(pc.className || pc.classId || ''),
            appearance: String(pc.appearance || '').trim(),
            bio: String(pc.bio || '').trim(),
            personality: String(pc.personality || '').trim(),
            sections: pc.sections && typeof pc.sections === 'object' ? deepClone(pc.sections) : {},
            personaName: String(persona?.name || '').trim(),
            personaDescription: String(persona?.description || '').trim(),
        },
        gold,
        items,
        location: String(world?.location || ''),
        presentNames,
        worldTime: String(world?.time || ''),
        decisions: decisions && typeof decisions === 'object' ? deepClone(decisions) : {},
    };
}

async function invokeTier2(script, hookName, payload, opts = {}) {
    if (script.language === 'javascript' && script.code?.trim()) {
        return await runJsHook({ code: script.code, hookName, payload, timeoutMs: opts.timeoutMs || 1500 });
    }
    if (script.language === 'python' && script.code?.trim()) {
        return await (opts.runPythonHook || runPythonHook)({ code: script.code, hookName, payload, pyodideBaseUrl: opts.pyodideBaseUrl });
    }
    return { ok: true, missing: true, result: null, logs: [] };
}

/**
 * Bodies of the tracker cards a script owns, keyed by tag. A hook may return `memoBlock` or
 * `memoBlocks` itself; otherwise `renderMemo(state, ctx)` supplies a string, `{ memoBlock }`,
 * `{ memoBlocks }` or a `{ [TAG]: body }` map. Tags the script doesn't declare are ignored.
 */
async function resolveMemoBlocks(script, hookResult, { data, previous = {}, ctx = {}, logs }, opts) {
    const tags = getScriptTrackers(script).map(t => t.tag);
    if (!tags.length) return { memoBlocks: {}, error: null };

    const collect = (res) => {
        if (typeof res === 'string') return { [tags[0]]: res };
        if (!res || typeof res !== 'object') return {};
        const out = {};
        for (const [key, body] of Object.entries(res.memoBlocks || {})) {
            const tag = sanitizeTrackerTag(key);
            if (tags.includes(tag)) out[tag] = String(body ?? '');
        }
        if (typeof res.memoBlock === 'string') out[tags[0]] = res.memoBlock;
        return out;
    };

    const explicit = collect(hookResult);
    if (Object.keys(explicit).length) return { memoBlocks: { ...previous, ...explicit }, error: null };

    const res = await invokeTier2(script, 'renderMemo', { state: data, ctx }, opts);
    logs.push(...(res.logs || []));
    if (!res.ok) return { memoBlocks: previous, error: res.error };
    const wrapped = res.result && typeof res.result === 'object' && ('memoBlocks' in res.result || 'memoBlock' in res.result);
    return { memoBlocks: { ...previous, ...collect(wrapped || typeof res.result === 'string' ? res.result : { memoBlocks: res.result }) }, error: null };
}

export async function initializeScriptState(script, ctx = {}, opts = {}) {
    let data = validateStatData(script.schema, {});
    let logs = [];
    let error = null;

    if (script.language !== 'declarative' && script.code?.trim()) {
        const res = await invokeTier2(script, 'initState', { ctx }, opts);
        logs = res.logs || [];
        if (!res.ok) error = res.error;
        else if (res.result && typeof res.result === 'object') {
            data = validateStatData(script.schema, { ...data, ...res.result });
        }
    }

    data = applyComputedFormulas(script.formulas, data);
    // A failed init must not run renderMemo on a state the script never produced.
    const memo = error ? { memoBlocks: {} } : await resolveMemoBlocks(script, null, { data, ctx, logs }, opts);
    return { data, memoBlocks: memo.memoBlocks, firedEvents: [], portraitUrl: script.portraitUrl || '', logs, error: error || memo.error || null };
}

export async function runScriptBeforeGenerate({
    script,
    scriptState,
    userText = '',
    worldTime = '',
    elapsedHours = 0,
    dayChanged = false,
    otherScripts = {},
    hostState = null,
    ledger = null,
    names = {},
    opts = {},
}) {
    let data = deepClone(scriptState?.data || validateStatData(script.schema, {}));
    let firedEvents = [...(scriptState?.firedEvents || [])];
    let portraitUrl = scriptState?.portraitUrl || script.portraitUrl || '';
    const logs = [];
    const injections = [];
    let hookResult = null;
    let appendMarkdown = '';
    let stripCommand = false;
    let error = null;

    const command = parseCommandInvocation(userText, script.commandPrefix);
    if (command && ledger) {
        ledger.recordPreTurn(script.id, command.action, { argsText: command.argsText });
    }

    const ctx = {
        ...hostCtx(names),
        userText,
        userMessage: userText,
        command,
        worldTime,
        elapsedHours,
        time: {
            deltaMinutes: Math.max(0, Math.round((Number(elapsedHours) || 0) * 60)),
            dayChanged: Boolean(dayChanged),
            worldTime,
            current: worldTime,
        },
        otherScripts,
        hostState: hostState ? deepClone(hostState) : null,
    };

    // Tier 2 hook
    if (script.language !== 'declarative' && script.code?.trim()) {
        const res = await invokeTier2(script, 'onBeforeGenerate', { state: data, ctx }, opts);
        logs.push(...(res.logs || []));
        if (!res.ok) {
            error = res.error;
        } else if (res.result && typeof res.result === 'object') {
            hookResult = res.result;
            if (res.result.state && typeof res.result.state === 'object') data = res.result.state;
            if (res.result.promptInjection) injections.push(String(res.result.promptInjection));
            if (res.result.stripCommand) stripCommand = true;
            if (res.result.portraitUrl) portraitUrl = sanitizePortraitUrl(res.result.portraitUrl);
            if (res.result.appendMarkdown) {
                appendMarkdown = String(res.result.appendMarkdown);
                ledger?.addAppendMarkdown?.(appendMarkdown);
            }
        }
    }

    // Tier 1 validation + computed formulas + EventPacks
    data = validateStatData(script.schema, data);
    data = applyComputedFormulas(script.formulas, data);
    const ep = evaluateEventPacks(script.eventPacks, data, firedEvents, ctx);
    data = ep.data;
    firedEvents = ep.firedEventIds;
    injections.push(...ep.injections);

    if (command && script.stripCommand) stripCommand = true;

    const memo = await resolveMemoBlocks(script, hookResult, { data, previous: scriptState?.memoBlocks, ctx, logs }, opts);
    error = error || memo.error;

    return {
        state: { data, memoBlocks: memo.memoBlocks, firedEvents, portraitUrl, lastError: error, updatedAt: Date.now() },
        command,
        stripCommand,
        promptInjection: injections.join('\n'),
        appendMarkdown,
        logs,
        error,
    };
}

export async function runScriptToolCall({
    script,
    scriptState,
    action,
    args = {},
    worldTime = '',
    otherScripts = {},
    hostState = null,
    ledger = null,
    names = {},
    opts = {},
}) {
    if (ledger) {
        const check = ledger.canRunToolCall(script.id, action, args);
        if (!check.allowed) {
            return {
                skipped: true,
                toolResult: { status: 'already_handled', reason: check.reason },
                state: scriptState,
                logs: [],
                error: null,
            };
        }
        ledger.recordToolCall(script.id, action, args);
    }

    let data = deepClone(scriptState?.data || validateStatData(script.schema, {}));
    let firedEvents = [...(scriptState?.firedEvents || [])];
    let portraitUrl = scriptState?.portraitUrl || script.portraitUrl || '';
    const logs = [];
    let hookResult = null;
    let toolResult = { ok: true };
    let appendMarkdown = '';
    let error = null;

    const ctx = {
        ...hostCtx(names),
        worldTime,
        time: { worldTime, current: worldTime },
        otherScripts,
        hostState: hostState ? deepClone(hostState) : null,
    };
    if (script.language !== 'declarative' && script.code?.trim()) {
        const res = await invokeTier2(script, 'onToolCall', { state: data, call: { action, args }, ctx }, opts);
        logs.push(...(res.logs || []));
        if (!res.ok) {
            error = res.error;
            toolResult = { ok: false, error };
        } else if (res.result && typeof res.result === 'object') {
            hookResult = res.result;
            if (res.result.state && typeof res.result.state === 'object') data = res.result.state;
            if (res.result.toolResult !== undefined) toolResult = res.result.toolResult;
            if (res.result.appendMarkdown) {
                appendMarkdown = String(res.result.appendMarkdown);
                ledger?.addAppendMarkdown(appendMarkdown);
            }
            if (res.result.portraitUrl) portraitUrl = sanitizePortraitUrl(res.result.portraitUrl);
        }
    }

    data = validateStatData(script.schema, data);
    data = applyComputedFormulas(script.formulas, data);
    const ep = evaluateEventPacks(script.eventPacks, data, firedEvents, ctx);
    data = ep.data;
    firedEvents = ep.firedEventIds;
    // EventPacks set off by a tool call reach the narrator through its result.
    if (ep.injections.length && toolResult && typeof toolResult === 'object' && !Array.isArray(toolResult)) {
        toolResult = { ...toolResult, events: ep.injections };
    }
    const memo = await resolveMemoBlocks(script, hookResult, { data, previous: scriptState?.memoBlocks, ctx, logs }, opts);
    error = error || memo.error;

    return {
        skipped: false,
        state: { data, memoBlocks: memo.memoBlocks, firedEvents, portraitUrl, lastError: error, updatedAt: Date.now() },
        toolResult,
        appendMarkdown,
        logs,
        error,
    };
}

/** Lets the host skip the sandbox (and Pyodide) after every reply for scripts without the hook. */
export function hasAfterGenerateHook(script) {
    return script?.language !== 'declarative' && /\b(onAfterGenerate|on_after_generate)\b/.test(script?.code || '');
}

export async function runScriptAfterGenerate({
    script,
    scriptState,
    assistantText = '',
    worldTime = '',
    otherScripts = {},
    hostState = null,
    ledger = null,
    names = {},
    opts = {},
}) {
    let data = deepClone(scriptState?.data || {});
    let portraitUrl = scriptState?.portraitUrl || script.portraitUrl || '';
    let memoBlocks = scriptState?.memoBlocks || {};
    let appendMarkdown = '';
    const logs = [];
    let error = null;

    if (hasAfterGenerateHook(script)) {
        const ctx = {
            ...hostCtx(names),
            assistantText,
            handledEarlier: Boolean(ledger?.hasHandledAnything()),
            worldTime,
            time: { worldTime, current: worldTime },
            otherScripts,
            hostState: hostState ? deepClone(hostState) : null,
        };
        const res = await invokeTier2(script, 'onAfterGenerate', { state: data, ctx }, opts);
        logs.push(...(res.logs || []));
        if (!res.ok) error = res.error;
        else if (res.result && typeof res.result === 'object') {
            if (res.result.state && typeof res.result.state === 'object') {
                data = applyComputedFormulas(script.formulas, validateStatData(script.schema, res.result.state));
            }
            if (res.result.portraitUrl) portraitUrl = sanitizePortraitUrl(res.result.portraitUrl);
            if (res.result.appendMarkdown) {
                appendMarkdown = String(res.result.appendMarkdown);
                ledger?.addAppendMarkdown(appendMarkdown);
            }
            const memo = await resolveMemoBlocks(script, res.result, { data, previous: memoBlocks, ctx, logs }, opts);
            memoBlocks = memo.memoBlocks;
            error = memo.error;
        }
    }

    return {
        state: { ...(scriptState || {}), data, memoBlocks, portraitUrl, lastError: error, updatedAt: Date.now() },
        appendMarkdown,
        logs,
        error,
    };
}
