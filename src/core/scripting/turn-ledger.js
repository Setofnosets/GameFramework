/**
 * Per-Turn Execution Ledger (modeled on Combat-Multihog's createTurnLedger).
 * Prevents double-firing between pre-turn !commands, mid-turn Script_<Name> tools,
 * and post-turn fallback parsing, and caps runaway tool loops.
 * Pure JS — zero DOM/SillyTavern dependencies.
 */

export function normalizeActionKey(name) {
    return String(name || '').trim().toLowerCase().replace(/[\s-]+/g, '_');
}

function canonicalKey(scriptId, action, args) {
    const norm = normalizeActionKey(action);
    let argsJson = '';
    try { argsJson = args && Object.keys(args).length ? JSON.stringify(args) : ''; } catch { argsJson = ''; }
    return `${scriptId}::${norm}::${argsJson}`;
}

export function createTurnLedger({ maxToolCalls = 8 } = {}) {
    const handledPreTurn = new Set();
    const handledPreTurnActions = new Set();
    const handledToolCalls = new Set();
    const pendingAppendMarkdown = [];
    let toolCallCount = 0;

    return {
        recordPreTurn(scriptId, action, args = {}) {
            handledPreTurn.add(canonicalKey(scriptId, action, args));
            handledPreTurnActions.add(`${scriptId}::${normalizeActionKey(action)}`);
        },

        canRunToolCall(scriptId, action, args = {}) {
            if (toolCallCount >= maxToolCalls) {
                return { allowed: false, reason: 'max_tool_calls_reached' };
            }
            const actionOnlyKey = `${scriptId}::${normalizeActionKey(action)}`;
            if (handledPreTurnActions.has(actionOnlyKey)) {
                return { allowed: false, reason: 'already_handled_in_pre_turn' };
            }
            const fullKey = canonicalKey(scriptId, action, args);
            if (handledToolCalls.has(fullKey)) {
                return { allowed: false, reason: 'duplicate_tool_call' };
            }
            return { allowed: true };
        },

        recordToolCall(scriptId, action, args = {}) {
            toolCallCount += 1;
            handledToolCalls.add(canonicalKey(scriptId, action, args));
        },

        addAppendMarkdown(snippet) {
            const s = String(snippet || '').trim();
            if (s && !pendingAppendMarkdown.includes(s)) {
                pendingAppendMarkdown.push(s);
            }
        },

        getPendingAppendMarkdown() {
            return [...pendingAppendMarkdown];
        },

        hasHandledAnything() {
            return handledPreTurn.size > 0 || handledToolCalls.size > 0;
        },

        getToolCallCount() {
            return toolCallCount;
        },
    };
}
