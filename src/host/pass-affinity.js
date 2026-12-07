/**
 * Epoch-based chat commit guards (ported from Combat-Multihog's pass-affinity.js).
 * Prevents late async worker completions from corrupting another chat even across A -> B -> A switches.
 */

export function canCommitPassForChat(passChatId, currentChatId, { aborted = false } = {}) {
    if (aborted) return false;
    if (passChatId == null || String(passChatId).length === 0) return false;
    if (currentChatId == null || String(currentChatId).length === 0) return false;
    return String(passChatId) === String(currentChatId);
}

let chatSwitchGeneration = 0;

export function invalidateChatCommitGuards() {
    chatSwitchGeneration++;
}

export function createChatCommitGuard(chatId, getCurrentChatId, { signal, canCommit } = {}) {
    const generation = chatSwitchGeneration;
    return () => generation === chatSwitchGeneration
        && !signal?.aborted
        && (!canCommit || canCommit())
        && canCommitPassForChat(chatId, getCurrentChatId());
}

export function assertChatCommit(canCommit) {
    if (canCommit()) return;
    const error = new Error('Active chat changed or operation cancelled.');
    error.name = 'AbortError';
    error.code = 'CHAT_OWNERSHIP_LOST';
    throw error;
}

export function chatCommitResult(canCommit, result) {
    assertChatCommit(canCommit);
    return result;
}

export function ignoreChatCancellation(handler) {
    return async function (...args) {
        try {
            return await handler.apply(this, args);
        } catch (error) {
            if (error?.code !== 'CHAT_OWNERSHIP_LOST') throw error;
        }
    };
}
