/**
 * AI Script Wizard with 1-pass automatic sandbox self-repair loop.
 * Drafts Tier 1 Declarative EventPacks or Tier 2 JS/Python scripts, validates them
 * in the real sandbox runner, and repairs syntax/runtime errors automatically once.
 */

import { sendLlmRequest } from './st.js';
import { parseClerkResponse } from '../modules/clerk-protocol.js';
import { normalizeScriptDef } from '../core/scripting/script-schema.js';
import { initializeScriptState } from '../core/scripting/script-engine.js';

export async function draftScriptWithAi({
    prompt,
    language = 'javascript',
    cardSummary = '',
    profileId = '',
    maxTokens = 4000,
}) {
    const sys = [
        'You are the GameFramework AI Script Wizard.',
        `Draft a clean, valid GameFramework .script.json object for language="${language}".`,
        'Return ONLY a single valid JSON object with fields: name, icon, language, commandPrefix, stripCommand, toolEnabled, actions, schema, formulas, eventPacks, hudLayout, trackerTag, gmPrompt, code.',
        'Each action is { name, description, params: [{ name, type, required, enum, description }] }; params are what the narrator fills in when it calls the script.',
        'hudLayout = { title, tabs: [{ id, label, widgets }] }. Widgets: section, stat, badge, meter, list, pills, spoiler_list, divider, button, buttons, input_action, and repeat ({ path, title: "{name}", subtitle, widgets }) for one card per entry of an array or object; add inline: true when each entry is just one button, so they share a row.',
        'Optional: set trackerTag and define renderMemo(state, ctx) (Python: render_memo) returning the compact text the narrator reads instead of the raw state JSON.',
        language === 'javascript'
            ? 'For JavaScript, define pure functions initState(ctx), onBeforeGenerate(state, ctx), and onToolCall(state, call, ctx). Do NOT use fetch/DOM.'
            : language === 'python'
                ? 'For Python, define init_state(ctx), on_before_generate(state, ctx), and on_tool_call(state, call, ctx) using stdlib only.'
                : 'For Declarative, populate schema, formulas, eventPacks (when/then), and hudLayout (tabs/widgets) with empty code.',
    ].join('\n');

    const user = [
        cardSummary ? `CHARACTER CARD CONTEXT:\n${cardSummary.slice(0, 1500)}\n` : '',
        `USER REQUEST:\n${prompt}`,
    ].join('\n');

    const raw = await sendLlmRequest({ profileId, messages: [{ role: 'system', content: sys }, { role: 'user', content: user }], maxTokens });
    const parsed = parseClerkResponse(raw);
    if (!parsed.ok) return { ok: false, error: parsed.parseError, script: null, repaired: false };

    let script = normalizeScriptDef({ ...parsed.updates, language });
    let check = await initializeScriptState(script, {});

    if (!check.error) {
        return { ok: true, script, validationLogs: check.logs, initialState: check.data, repaired: false };
    }

    // 1-pass automatic self-repair loop
    const repairRaw = await sendLlmRequest({
        profileId,
        messages: [
            { role: 'system', content: sys },
            { role: 'user', content: `Your previous script failed sandbox validation with error:\n${check.error}\n\nPrevious JSON:\n${JSON.stringify(script)}\n\nReturn ONLY the fixed JSON object.` },
        ],
        maxTokens,
    });
    const repairedParsed = parseClerkResponse(repairRaw);
    if (!repairedParsed.ok) {
        return { ok: false, error: `Validation failed (${check.error}) and repair parse failed.`, script, repaired: false };
    }
    script = normalizeScriptDef({ ...repairedParsed.updates, language });
    check = await initializeScriptState(script, {});
    return {
        ok: !check.error,
        script,
        validationLogs: check.logs,
        initialState: check.data,
        error: check.error,
        repaired: true,
    };
}
