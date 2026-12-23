/**
 * Runs the Defeat State: decides when one starts, picks its consequence, and closes it.
 * A defeat caused by a reply is recorded on that reply, so swiping it undoes the loss. One that
 * comes from a finished board fight or the player's own click survives swipes.
 */

import { getContext, sendLlmRequest } from './st.js';
import { gatherStoryContext } from './story-context.js';
import { parseClerkResponse } from '../modules/clerk-protocol.js';
import {
    DEFEAT_TRIGGERS,
    buildOutcomeDraftMessages,
    buildOutcomePickQuestion,
    drawOutcome,
    fallbackOutcomes,
    isDefeatOn,
    isPartyDown,
    normalizeOutcomes,
    pendingDefeatCheck,
    pickableOutcomes,
    resolveDefeatConfig,
} from '../modules/defeat.js';

const MODULE = 'defeat';
const CALL_TIMEOUT_MS = 20000;
const CONFIRM_THRESHOLD = 0.6;

export function createDefeatDirector({ store, getConfig, getRuntime, getRecentText, isBoardActive, onChanged, onToast }) {
    let work = Promise.resolve();
    const getChat = () => getContext()?.chat || [];
    const chatId = () => getContext()?.chatId;
    const state = () => store.getState(MODULE);
    const isOn = () => { const c = getConfig(); return c.enabled !== false && isDefeatOn(c); };

    /** Where an entry hangs: a message swipe, or `null` for an edit that survives swipes. */
    function anchorAt(msgIndex, swipe = null) {
        const msg = getChat()[msgIndex];
        const uid = msg ? store.stamp(msg)?.uid : null;
        return uid ? { uid, swipe: swipe ?? (typeof msg.swipe_id === 'number' ? msg.swipe_id : 0) } : null;
    }

    function record(anchor, source, delta, summary) {
        if (!anchor) return store.recordUserEdit(MODULE, { delta, summary });
        const idx = getChat().findIndex(m => m?.extra?.gf_uid === anchor.uid);
        if (idx < 0) return null;
        return store.recordEntry(idx, { module: MODULE, source: `defeat_${source}`, swipe: anchor.swipe, delta, summary });
    }

    /** One bounded model call: `null` on error or timeout, so a defeat never blocks the story. */
    async function attempt(run) {
        const abort = new AbortController();
        let timer;
        const timeout = new Promise(resolve => { timer = setTimeout(() => { abort.abort(); resolve(null); }, CALL_TIMEOUT_MS); });
        try {
            return await Promise.race([run(abort.signal), timeout]);
        } catch (err) {
            console.warn('[GameFramework] Defeat director call failed:', err);
            return null;
        } finally {
            clearTimeout(timer);
        }
    }

    /** Drafts the allowed outcomes from the story's tone and setting; built-in ones when the call fails. */
    async function draftOutcomes() {
        const cfg = getConfig();
        const owner = chatId();
        const runtime = getRuntime();
        const storyContext = gatherStoryContext(runtime, { maxChars: 5000, detailed: true });
        const lore = (runtime.lorebook?.getActiveEntries?.() || []).slice(0, 6)
            .map(e => `${e.title || e.id}: ${String(e.content || '').slice(0, 300)}`).join('\n');
        const raw = await attempt(signal => sendLlmRequest({
            profileId: cfg.workers?.overrides?.wizards || cfg.workers?.defaultClerkProfileId || '',
            messages: buildOutcomeDraftMessages({ storyContext, lore }),
            maxTokens: Math.min(2000, Number(cfg.workers?.maxTokens) || 1200),
            signal,
        }));
        if (chatId() !== owner) return null;
        const drafted = raw ? normalizeOutcomes(parseClerkResponse(raw).updates?.outcomes) : [];
        const ai = drafted.length >= 2;
        const sc = cfg.writingCraft?.enabled ? cfg.writingCraft.storyConfig || {} : {};
        const tone = [sc.tone, sc.genre, sc.difficulty].filter(Boolean).join(' ') || storyContext;
        const menu = { outcomes: ai ? drafted : fallbackOutcomes(tone), source: ai ? 'ai' : 'tone' };
        store.recordUserEdit(MODULE, { delta: { menu }, summary: 'Drafted defeat outcomes' });
        onChanged?.();
        return menu;
    }

    async function pickOutcome(key, anchor) {
        const owner = chatId();
        const stillOpen = () => chatId() === owner && state()?.key === key && !state().outcome;
        if (!state()?.menu) await draftOutcomes();
        if (!stillOpen()) return;
        const options = pickableOutcomes(state());
        if (!options.length) return;
        let answer = null;
        if (options.length > 1) {
            const s = state();
            const res = await attempt(signal => getRuntime().decisions.runDecisionsRequest({
                job: 'defeat_outcome',
                state: { howTheyLost: DEFEAT_TRIGGERS[s.trigger], cause: s.cause, recentScene: String(getRecentText(4) || '').slice(-2400) },
                questions: { outcome: buildOutcomePickQuestion(options) },
                sessionId: owner || '',
                signal,
            }));
            answer = res?.ok && res.answers?.outcome?.type === 'choice' ? res.answers.outcome : null;
        }
        if (!stillOpen()) return;
        const outcome = drawOutcome(options, answer);
        record(anchor, 'outcome', { outcome, forKey: key }, `Consequence: ${outcome.label}`);
        onChanged?.();
    }

    function start({ trigger, cause = '', stakes = '', anchor = null, held }) {
        if (!isOn() || state()?.active) return false;
        const key = `d_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
        const outcome = stakes ? { id: 'stakes', label: 'What was at stake', description: stakes } : undefined;
        record(anchor, 'start', { start: { key, trigger, cause, outcome }, ...(held === undefined ? {} : { held }) }, `Defeat: ${DEFEAT_TRIGGERS[trigger]}`);
        if (state()?.key !== key) return false;
        if (!outcome) work = work.then(() => pickOutcome(key, anchor)).catch(err => console.warn('[GameFramework] Defeat outcome:', err));
        if (trigger !== 'manual') {
            onToast?.({
                level: 'warning',
                text: `Defeat: ${DEFEAT_TRIGGERS[trigger]}. The story will hold you to it.`,
                actionLabel: 'Cancel',
                onAction: () => { if (state()?.key === key) cancel(); },
            });
        }
        onChanged?.();
        return true;
    }

    /**
     * Starts a defeat when the whole party is down, once per time they go down. It hangs on the last
     * message that stays when this generation runs, so swiping the reply that downed them undoes it.
     */
    function checkParty(type) {
        const cfg = getConfig();
        const msgIndex = getChat().findLastIndex(m => m && !m.is_system && (type !== 'swipe' || m.is_user));
        if (!isOn() || !cfg.modules?.rpgSheet || isBoardActive() || msgIndex < 0) return;
        const down = isPartyDown(store.getState('rpgSheet'));
        const s = state();
        if (down === s.held) return;
        const anchor = anchorAt(msgIndex);
        if (!anchor) return;
        if (down && !s.active && resolveDefeatConfig(cfg).triggers.hp) start({ trigger: 'hp', anchor, held: true });
        else record(anchor, 'held', { held: down }, down ? 'Party down' : 'Party back on their feet');
    }

    /** Applies one check result for a reply. */
    function applyCheck({ check, passed, cause = '', msgIndex, swipe = null }) {
        // The answer is for the state that was asked about; a click may have changed it since.
        if (!isOn() || !passed || isBoardActive() || pendingDefeatCheck(getConfig(), state()) !== check) return;
        // Re-running an old reply says nothing about where the story is now.
        if (msgIndex < 0 || getChat().slice(msgIndex + 1).some(m => m && !m.is_user && !m.is_system)) return;
        const anchor = anchorAt(msgIndex, swipe);
        if (!anchor) return;
        if (check === 'lost') { start({ trigger: 'story', cause, anchor }); return; }
        record(anchor, 'judge', check === 'shown' ? { shown: true } : { release: { reason: 'Earned in the story' } }, check === 'shown' ? 'Defeat shown on the page' : 'Defeat over');
        onChanged?.();
    }

    function cancel() {
        store.recordUserEdit(MODULE, { delta: { cancel: true }, summary: 'Cancelled the defeat' });
        onChanged?.();
    }

    return {
        /** Awaited before a prompt is built, so a new defeat has its consequence. */
        settled: () => work,
        /** The loss still has to land, or the story is over: no new fight can start. */
        blocksCombat: () => isOn() && Boolean(state()?.active) && state().phase !== 'aftermath',
        checkParty,
        draftOutcomes,
        cancel,

        /** Counts a narrator reply. */
        onReply(msgIndex) {
            const s = isOn() ? state() : null;
            if (!s || (!s.active && !s.muted)) return;
            record(anchorAt(msgIndex), 'tick', { tick: true, maxAftermath: resolveDefeatConfig(getConfig()).maxAftermathReplies }, 'Defeat reply count');
            onChanged?.();
        },

        /** Decision model verdict: { check, probability }. */
        onDecision(verdict, msgIndex, swipe) {
            if (!verdict?.check) return;
            const threshold = verdict.check === 'shown' ? CONFIRM_THRESHOLD : resolveDefeatConfig(getConfig()).threshold;
            applyCheck({ check: verdict.check, passed: verdict.probability >= threshold, msgIndex, swipe });
        },

        /** Clerk report, e.g. { lost: true, cause }. */
        onClerkReport(report, msgIndex, swipe) {
            const check = pendingDefeatCheck(getConfig(), state());
            if (!check || getConfig().decisions?.enabled) return;
            applyCheck({ check, passed: report?.[check] === true, cause: report?.cause, msgIndex, swipe });
        },

        /** A prose fight the Clerk closed as lost. */
        onNarratedDefeat(summary, msgIndex, swipe) {
            if (!resolveDefeatConfig(getConfig()).triggers.story) return;
            const anchor = anchorAt(msgIndex, swipe);
            if (anchor) start({ trigger: 'fight', cause: summary, anchor });
        },

        onBoardFinished(outcome, stakes = '') {
            const { triggers } = resolveDefeatConfig(getConfig());
            const trigger = outcome === 'surrender' && triggers.surrender ? 'surrender' : outcome === 'defeat' && triggers.hp ? 'fight' : '';
            if (trigger) start({ trigger, stakes, held: isPartyDown(store.getState('rpgSheet')) });
        },

        declare: (cause = '') => start({ trigger: 'manual', cause }),

        setOutcome(outcome) {
            store.recordUserEdit(MODULE, { delta: { outcome }, summary: `Consequence: ${outcome.label}` });
            onChanged?.();
        },

        release() {
            store.recordUserEdit(MODULE, { delta: { release: { reason: 'Ended by you' } }, summary: 'Ended the defeat' });
            onChanged?.();
        },

        saveMenu(outcomes) {
            store.recordUserEdit(MODULE, { delta: { menu: { outcomes, source: 'user' } }, summary: 'Edited defeat outcomes' });
            onChanged?.();
        },
    };
}
