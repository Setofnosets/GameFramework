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
import { parseCommandInvocation, sanitizePortraitUrl } from './script-schema.js';
import { runJsHook } from './runner-js.js';
import { runPythonHook } from './runner-python.js';

async function invokeTier2(script, hookName, payload, opts = {}) {
    if (script.language === 'javascript' && script.code?.trim()) {
        return await runJsHook({ code: script.code, hookName, payload, timeoutMs: opts.timeoutMs || 1500 });
    }
    if (script.language === 'python' && script.code?.trim()) {
        return await runPythonHook({ code: script.code, hookName, payload, pyodideBaseUrl: opts.pyodideBaseUrl });
    }
    return { ok: true, missing: true, result: null, logs: [] };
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
    return { data, firedEvents: [], portraitUrl: script.portraitUrl || '', logs, error };
}

export async function runScriptBeforeGenerate({
    script,
    scriptState,
    userText = '',
    worldTime = '',
    elapsedHours = 0,
    dayChanged = false,
    otherScripts = {},
    ledger = null,
    opts = {},
}) {
    let data = deepClone(scriptState?.data || validateStatData(script.schema, {}));
    let firedEvents = [...(scriptState?.firedEvents || [])];
    let portraitUrl = scriptState?.portraitUrl || script.portraitUrl || '';
    const logs = [];
    const injections = [];
    let appendMarkdown = '';
    let stripCommand = false;
    let error = null;

    const command = parseCommandInvocation(userText, script.commandPrefix);
    if (command && ledger) {
        ledger.recordPreTurn(script.id, command.action, { argsText: command.argsText });
    }

    const ctx = {
        userText,
        command,
        worldTime,
        elapsedHours,
        time: {
            deltaMinutes: Math.max(0, Math.round((Number(elapsedHours) || 0) * 60)),
            dayChanged: Boolean(dayChanged),
            worldTime,
        },
        otherScripts,
    };

    // Tier 2 hook
    if (script.language !== 'declarative' && script.code?.trim()) {
        const res = await invokeTier2(script, 'onBeforeGenerate', { state: data, ctx }, opts);
        logs.push(...(res.logs || []));
        if (!res.ok) {
            error = res.error;
        } else if (res.result && typeof res.result === 'object') {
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

    return {
        state: { data, firedEvents, portraitUrl, lastError: error, updatedAt: Date.now() },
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
    ledger = null,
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
    let toolResult = { ok: true };
    let appendMarkdown = '';
    let error = null;

    const ctx = { worldTime, otherScripts };
    if (script.language !== 'declarative' && script.code?.trim()) {
        const res = await invokeTier2(script, 'onToolCall', { state: data, call: { action, args }, ctx }, opts);
        logs.push(...(res.logs || []));
        if (!res.ok) {
            error = res.error;
            toolResult = { ok: false, error };
        } else if (res.result && typeof res.result === 'object') {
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

    return {
        skipped: false,
        state: { data, firedEvents, portraitUrl, lastError: error, updatedAt: Date.now() },
        toolResult,
        appendMarkdown,
        logs,
        error,
    };
}

export async function runScriptAfterGenerate({
    script,
    scriptState,
    assistantText = '',
    ledger = null,
    opts = {},
}) {
    let data = deepClone(scriptState?.data || {});
    let portraitUrl = scriptState?.portraitUrl || script.portraitUrl || '';
    let appendMarkdown = '';
    const logs = [];
    let error = null;

    if (script.language !== 'declarative' && script.code?.trim()) {
        const res = await invokeTier2(script, 'onAfterGenerate', {
            state: data,
            ctx: { assistantText, handledEarlier: Boolean(ledger?.hasHandledAnything()) },
        }, opts);
        logs.push(...(res.logs || []));
        if (!res.ok) error = res.error;
        else if (res.result && typeof res.result === 'object') {
            if (res.result.state && typeof res.result.state === 'object') data = res.result.state;
            if (res.result.portraitUrl) portraitUrl = sanitizePortraitUrl(res.result.portraitUrl);
            if (res.result.appendMarkdown) {
                appendMarkdown = String(res.result.appendMarkdown);
                ledger?.addAppendMarkdown(appendMarkdown);
            }
        }
    }

    return {
        state: { ...(scriptState || {}), data, portraitUrl, lastError: error, updatedAt: Date.now() },
        appendMarkdown,
        logs,
        error,
    };
}
