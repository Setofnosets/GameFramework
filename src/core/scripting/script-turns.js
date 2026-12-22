/**
 * Ties card-script state changes to the chat message that caused them, so swiping, regenerating,
 * deleting and tool-call continuations never apply the same change twice.
 *
 * - Pre-turn changes (!commands, clock, EventPacks) hang on the user message and run once for it.
 * - Tool-call changes hang on the tool message or reply swipe that made them.
 * - HUD buttons hang on whatever message is last when they are clicked.
 * - onAfterGenerate changes hang on the reply swipe they read.
 * Markdown a hook returned is kept on its entry, so every swipe of the reply shows it again.
 * Pure JS — zero DOM/SillyTavern dependencies.
 */

const MODULE = 'scripts';

export const SCRIPT_SOURCES = Object.freeze({
    pre: 'script_pre',
    tool: 'script_tool',
    hud: 'script_hud',
    after: 'script_after',
});

function isToolMessage(msg) {
    return Array.isArray(msg?.extra?.tool_invocations);
}

function lastUserIndex(chat) {
    for (let i = chat.length - 1; i >= 0; i--) {
        if (chat[i]?.is_user) return i;
    }
    return -1;
}

/** True when ST is generating again only to answer the tool calls of the turn already running. */
export function isToolContinuation(chat = [], type = '') {
    if (type === 'swipe' || type === 'regenerate') return false;
    return isToolMessage(chat[chat.length - 1]);
}

/** Text without script markdown added earlier (a continued reply has it in the middle). */
function stripMarkdown(text, snippets) {
    return snippets.reduce((t, s) => t.replace(`\n\n${s}`, () => ''), String(text || ''));
}

/**
 * Follows ST's generation events to find the finished narrator reply. ST announces a message before
 * or after the generation ends (it depends on streaming), and a reply that also calls tools is only
 * an intermediate step: another generation starts instead of ending.
 */
export function createReplyTracker(onFinished) {
    let gen = null;
    const settle = () => {
        if (!gen?.ended || !gen.uid) return;
        const { uid } = gen;
        gen = null;
        onFinished(uid);
    };
    return {
        started(type, dryRun) {
            if (dryRun || type === 'quiet' || type === 'impersonate') return;
            gen = { ended: false, uid: null };
        },
        /** Greetings and messages added by slash commands or extensions are not replies. */
        received(uid, type) {
            if (!gen || ['first_message', 'command', 'extension'].includes(type)) return;
            gen.uid = uid;
            settle();
        },
        ended() {
            if (!gen) return;
            gen.ended = true;
            settle();
        },
        reset() {
            gen = null;
        },
    };
}

export function createScriptTurns({ store, getChat }) {
    /** User messages aren't stamped by default; one that already has a reply must sort before it. */
    function stampUser(chat, idx) {
        const msg = chat[idx];
        if (typeof msg?.extra?.gf_seq !== 'number') {
            const next = chat.slice(idx + 1).find(m => typeof m?.extra?.gf_seq === 'number');
            const stamped = store.stamp(msg);
            if (next && stamped && stamped.seq >= next.extra.gf_seq) {
                msg.extra.gf_seq = next.extra.gf_seq - 0.5;
            }
        }
        return store.stamp(msg);
    }

    function record(msgIndex, source, { states = {}, text = '', summary = '', event = '', markdown = [] }) {
        const msg = getChat()[msgIndex];
        if (!msg) {
            store.recordUserEdit(MODULE, { delta: { batchStates: states }, summary });
            return;
        }
        const shown = markdown.filter(Boolean);
        const s = store.stamp(msg);
        store.settleUserEdits(MODULE, s.seq);
        store.recordEntry(msgIndex, {
            module: MODULE,
            delta: { batchStates: states, ...(shown.length ? { markdown: shown } : {}) },
            summary,
            source,
            notes: event ? [event] : [],
            raw: source === SCRIPT_SOURCES.pre ? text : null,
            replace: false,
        });
    }

    /** HUD actions taken since the previous user message, which the narrator hasn't heard about. */
    function hudEntries(chat, userIdx) {
        const prevIdx = lastUserIndex(chat.slice(0, userIdx));
        const from = prevIdx >= 0 ? chat[prevIdx]?.extra?.gf_seq ?? -Infinity : -Infinity;
        const to = chat[userIdx].extra.gf_seq;
        return store.getActiveEntries(MODULE)
            .filter(e => e.source === SCRIPT_SOURCES.hud && e.seq > from && e.seq <= to);
    }

    function hudEvents(chat, userIdx) {
        return hudEntries(chat, userIdx).flatMap(e => e.notes);
    }

    /** Markdown the scripts of this turn want shown, minus what an earlier message of the turn shows. */
    function replyMarkdown(chat, msgIndex) {
        const userIdx = lastUserIndex(chat.slice(0, msgIndex));
        if (userIdx < 0) return [];
        const user = stampUser(chat, userIdx);
        const reply = store.stamp(chat[msgIndex]);
        const own = store.getActiveEntries(MODULE).filter(e =>
            (e.source === SCRIPT_SOURCES.pre && e.uid === user.uid)
            || (e.source === SCRIPT_SOURCES.tool && e.seq >= user.seq && e.seq <= reply.seq)
            || (e.source === SCRIPT_SOURCES.after && e.uid === reply.uid));
        const snippets = [...hudEntries(chat, userIdx), ...own]
            .flatMap(e => e.delta?.markdown || [])
            .map(s => String(s).trim())
            .filter(Boolean);
        const earlier = chat.slice(userIdx + 1, msgIndex).map(m => String(m?.mes || ''));
        return [...new Set(snippets)].filter(s => !earlier.some(mes => mes.includes(s)));
    }

    return {
        /** Gives the last user message its uid, so other per-turn records can point at it. */
        stampLastUser() {
            const chat = getChat();
            const idx = lastUserIndex(chat);
            if (idx >= 0) stampUser(chat, idx);
        },

        /**
         * Starts (or resumes) the turn of the last user message.
         * `fresh` is false when its scripts already ran: the stored event is reused and nothing runs.
         */
        begin(userText = '') {
            const chat = getChat();
            const idx = lastUserIndex(chat);
            if (idx < 0) return { fresh: true, userIndex: -1, states: store.getState(MODULE)?.states || {}, events: [] };
            const { uid, seq } = stampUser(chat, idx);

            // Tool results stay in the chat when the final reply is swiped, so their changes do too.
            const toolIdx = chat.findLastIndex((m, i) => i > idx && isToolMessage(m));
            if (toolIdx > idx) {
                const toolUid = chat[toolIdx].extra.gf_uid;
                store.moveEntries(MODULE, e => e.source === SCRIPT_SOURCES.tool && e.uid === uid && e.uid !== toolUid, toolIdx);
            }

            const pre = store.getActiveEntries(MODULE).find(e => e.source === SCRIPT_SOURCES.pre && e.uid === uid);
            if (pre && pre.raw === userText) {
                return { fresh: false, userIndex: idx, events: [...hudEvents(chat, idx), ...pre.notes] };
            }
            // The user edited the message: everything it caused is void.
            if (pre) store.dropEntries(MODULE, e => e.source !== 'user' && e.seq >= seq);
            return {
                fresh: true,
                userIndex: idx,
                states: (pre ? store.getStateBefore(MODULE, seq) : store.getState(MODULE))?.states || {},
                events: hudEvents(chat, idx),
            };
        },

        commitPreTurn(userIndex, { states, text, events = [], markdown = [] }) {
            record(userIndex, SCRIPT_SOURCES.pre, { states, text, summary: 'Pre-turn script tick', event: events.join('\n'), markdown });
        },

        recordTool(states, summary, markdown = []) {
            record(getChat().length - 1, SCRIPT_SOURCES.tool, { states, summary, markdown });
        },

        recordHud(states, summary, event = '', markdown = []) {
            record(getChat().length - 1, SCRIPT_SOURCES.hud, { states, summary, event, markdown });
        },

        /**
         * Starts the after-reply pass: the narrator's own text and whether onAfterGenerate may run.
         * A continued reply replaces its earlier pass, unless the state has moved on since.
         */
        beginReply(msgIndex) {
            const chat = getChat();
            const msg = chat[msgIndex];
            if (!msg || msg.is_user || msg.is_system || lastUserIndex(chat.slice(0, msgIndex)) < 0) return null;
            const shown = replyMarkdown(chat, msgIndex);
            const { uid } = store.stamp(msg);
            const entries = store.getActiveEntries(MODULE);
            const earlier = entries.find(e => e.source === SCRIPT_SOURCES.after && e.uid === uid);
            const runHooks = !earlier || entries.at(-1) === earlier;
            if (earlier && runHooks) store.dropEntries(MODULE, e => e.id === earlier.id);
            return { text: stripMarkdown(msg.mes, shown), runHooks, shown };
        },

        recordAfter(msgIndex, states, markdown = []) {
            record(msgIndex, SCRIPT_SOURCES.after, { states, summary: 'After-reply script pass', markdown });
        },

        /** Puts the turn's script markdown at the end of the reply, replacing what was `shown` before. */
        showMarkdown(msgIndex, shown = []) {
            const chat = getChat();
            const msg = chat[msgIndex];
            const snippets = replyMarkdown(chat, msgIndex);
            msg.mes = [stripMarkdown(msg.mes, [...new Set([...shown, ...snippets])]), ...snippets].join('\n\n');
            if (Array.isArray(msg.swipes)) msg.swipes[msg.swipe_id ?? 0] = msg.mes;
        },

        /** Reply arrived: tool changes without a tool message of their own belong to this swipe. */
        settleReply(msgIndex) {
            const chat = getChat();
            const idx = lastUserIndex(chat.slice(0, msgIndex));
            const uid = chat[idx]?.extra?.gf_uid;
            if (uid) store.moveEntries(MODULE, e => e.source === SCRIPT_SOURCES.tool && e.uid === uid, msgIndex);
        },
    };
}
