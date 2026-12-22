/**
 * Decides, from the chat itself, how long a finished fight's result stays in the prompt and when a
 * generation rewrites a turn instead of starting a new one. Pure JS — zero DOM/SillyTavern dependencies.
 */

const REWRITES = new Set(['swipe', 'regenerate']);

const isToolMessage = (msg) => Array.isArray(msg?.extra?.tool_invocations);
const isReply = (msg) => Boolean(msg) && !msg.is_user && !msg.is_system && !isToolMessage(msg);
const uidOf = (msg) => msg?.extra?.gf_uid || '';

/** Messages the coming reply will follow; a swiped or continued reply is still last in the chat. */
function chatBeforeReply(chat, type) {
    return (type === 'swipe' || type === 'continue') && isReply(chat[chat.length - 1]) ? chat.slice(0, -1) : chat;
}

/**
 * Keeps a combat outcome until a reply has been written with it, and for every swipe of that reply.
 * `sentAfter` is the uid of the message that reply follows. Returns the same object when nothing changed.
 * @returns {object|null}
 */
export function advanceCombatOutcome(outcome, chat = [], type = '') {
    if (!outcome) return null;
    const at = outcome.sentAfter ? chat.findIndex(m => uidOf(m) === outcome.sentAfter) : -1;
    if (at < 0) {
        const anchor = chatBeforeReply(chat, type).findLast(m => m?.is_user || isReply(m));
        const sentAfter = uidOf(anchor);
        return sentAfter && sentAfter !== outcome.sentAfter ? { ...outcome, sentAfter } : outcome;
    }
    if (REWRITES.has(type) || type === 'continue' || isToolMessage(chat[chat.length - 1])) return outcome;
    return chat.slice(at + 1).some(isReply) ? null : outcome;
}

/**
 * Loads a stored outcome. Outcomes saved before `finishedAt` existed were never cleared after use,
 * so they are old results the narrator has already heard.
 */
export function restoreCombatOutcome(stored) {
    return stored?.finishedAt ? stored : null;
}

/**
 * Follows which turn branch verdicts belong to, so a verdict replaced by a swipe leaves the streak.
 * @param {{key: string, base: string[]}|null} prev turn seen by the previous generation
 * @returns {{turn: {key: string, base: string[]}|null, rewrite: boolean}|null} null while the same turn goes on
 */
export function advanceBranchTurn(prev, chat = [], type = '', history = []) {
    const last = chat[chat.length - 1];
    if (isToolMessage(last) || type === 'continue') return null;
    const key = uidOf(chat.findLast(m => m?.is_user));
    if (key && prev?.key === key && (REWRITES.has(type) || last?.is_user)) return { turn: prev, rewrite: true };
    return { turn: key ? { key, base: [...history] } : null, rewrite: false };
}
