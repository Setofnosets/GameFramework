/**
 * Story planner (docs/planning-roadmap.md). Drafts plans in the background, runs one of them at a
 * time, and records what the checks say about it.
 *
 * A draft reads the chat up to the player's last message and hangs there, so swiping the newest
 * reply does not throw it away. Everything a reply does to the running plan hangs on that reply.
 */

import { getContext, sendLlmRequest, name1 } from './st.js';
import { createChatCommitGuard } from './pass-affinity.js';
import { gatherStoryContext } from './story-context.js';
import { drawOutcome } from '../modules/defeat.js';
import {
    applyPlanCheck,
    buildPlanCheckRequest,
    buildPlanDraftMessages,
    buildPlanRewriteMessages,
    collectLooseEnds,
    drawPlanKinds,
    hasEnoughLooseEnds,
    judgePlans,
    knownPeople,
    lastPickedKind,
    previousPurposes,
    readPlanDraft,
    readPlanRewrite,
    resolvePlanningConfig,
} from '../modules/planning.js';
import { activeRun, emptyRunState, isPlanningOn, needsRewrite, PLAN_REST, readPlanClerkReport, waitingPlan } from '../modules/plan-run.js';

const MODULE = 'planning';
const MESSAGES_READ = 20;
/**
 * Three plans take about 1,500 tokens, but a thinking model spends its thinking from the same limit,
 * and 16,000 has cut one off. Tried in order, since some models refuse a limit above their own maximum.
 */
const DRAFT_TOKENS = [32000, 16000];
const CHECK_TOKENS = 8000;
/** Replies to wait after a background call that failed, so a broken connection is not tried every time. */
const WAIT_AFTER_FAILURE = 5;

/** Story text only: no thinking, no offered choices (the player may never have taken them), no markup. */
function storyText(mes) {
    return String(mes || '')
        .replace(/<(think(?:ing)?|thought)>[\s\S]*?<\/\1>/gi, '')
        .replace(/<choices\b[^>]*>[\s\S]*?(?:<\/choices\s*>|$)/gi, '')
        .replace(/<[^>]+>/g, '')
        .trim();
}

export function createPlanDirector({ store, getConfig, getRuntime, stampLastUser, isBlocked, onChanged }) {
    let running = null; // the background job at work: a draft or a rewrite
    let drafting = false;
    let told = null; // { key, sent }: what the latest prompt told the narrator
    let holdOff = 0;

    const getChat = () => getContext()?.chat || [];
    const state = () => ({ ...emptyRunState(), drafts: [], ...store.getState(MODULE) }); // chats from before plans could run lack parts
    const isOn = () => { const c = getConfig(); return c.enabled !== false && isPlanningOn(c); };
    const current = () => (isOn() ? activeRun(getConfig(), state()) : null);
    const userName = () => name1 || getContext()?.name1 || 'the player';
    const swipeOf = (msg) => (typeof msg?.swipe_id === 'number' ? msg.swipe_id : 0);

    const readMessages = (end) => getChat().slice(0, end)
        .map((m, index) => ({ index, name: m?.name || (m?.is_user ? 'Player' : 'Narrator'), isUser: Boolean(m?.is_user), text: m?.is_system ? '' : storyText(m?.mes) }))
        .filter(m => m.text)
        .slice(-MESSAGES_READ);

    /** One planner call; a refused limit gets another try with a lower one. */
    async function askPlanner(job, messages, canCommit) {
        const cfg = getConfig();
        getRuntime().clerk?.logPrompt?.(job, messages);
        const ask = (maxTokens) => sendLlmRequest({
            profileId: cfg.workers?.overrides?.planner || cfg.workers?.defaultClerkProfileId || '',
            messages,
            maxTokens,
        });
        const usual = Math.max(4000, Number(cfg.workers?.maxTokens) || 0);
        const limits = [...DRAFT_TOKENS.filter(n => n > usual), usual];
        for (const [i, limit] of limits.entries()) {
            try {
                return await ask(limit);
            } catch (err) {
                if (i === limits.length - 1 || !canCommit()) throw err;
            }
        }
    }

    async function check(plans, messages) {
        const request = buildPlanCheckRequest(plans, { userName: userName(), recentText: messages.slice(-4).map(m => m.text).join('\n'), boldness: resolvePlanningConfig(getConfig()).boldness });
        if (!Object.keys(request.questions).length) return {};
        const res = await getRuntime().decisions.runDecisionsRequest({ job: 'plan_check', ...request, sessionId: getContext()?.chatId || '', maxTokens: CHECK_TOKENS });
        return res?.ok ? res.answers : {};
    }

    async function runDraft({ auto = false } = {}) {
        const cfg = getConfig();
        if (!isOn()) return { ok: false, error: 'Story Plans is turned off.' };
        const chatId = getContext()?.chatId;
        const chat = getChat();
        const anchorIndex = chat.findLastIndex(m => m?.is_user);
        if (!chatId || anchorIndex < 0) return { ok: false, error: 'Send a message first, so there is a story to plan for.' };

        const messages = readMessages(anchorIndex + 1);
        const all = store.getAllState();
        const looseEnds = collectLooseEnds({ config: cfg, state: all, messages });
        if (!hasEnoughLooseEnds(looseEnds)) return { ok: false, error: 'The story has too few loose ends yet. Play a little further and try again.' };

        const settings = resolvePlanningConfig(cfg);
        for (const kind of state().avoid) settings.kinds[kind] = 'never';
        const lastKind = lastPickedKind(all[MODULE]);
        const kinds = drawPlanKinds(settings, lastKind);
        if (!kinds.length) return { ok: false, error: 'No kind of plan is left to choose from. Allow at least one in the Plans tab.' };

        stampLastUser();
        const anchorUid = store.stamp(chat[anchorIndex])?.uid;
        const canCommit = createChatCommitGuard(chatId, () => getContext()?.chatId);
        const people = knownPeople(all);

        const storyContext = gatherStoryContext(getRuntime(), { maxChars: 5000, detailed: true, recentCount: 0 });
        const raw = await askPlanner('plan_draft', buildPlanDraftMessages({
            looseEnds,
            storyContext,
            people: Object.values(people).map(p => p.name),
            userName: userName(),
            kinds,
            settings,
            previous: previousPurposes(all[MODULE]),
        }), canCommit);
        if (!canCommit()) return { ok: false, cancelled: true };
        const { plans: drafted, cutOff } = readPlanDraft(raw);
        const judged = judgePlans(drafted, { looseEnds, people, storyContext, userName: userName(), lastKind, kinds, settings });
        if (!judged.length) {
            console.warn('[GameFramework] Story planner answer without a usable plan (spoilers):', raw);
            return {
                ok: false,
                error: cutOff
                    ? 'The planner\'s answer stopped before a plan was finished. Thinking models can use up their token limit this way. Try again, or pick another model for the Story Planner under Workers & Connections.'
                    : 'The planner\'s answer could not be read. Try again.',
            };
        }

        const answers = await check(judged, messages);
        if (!canCommit()) return { ok: false, cancelled: true };
        const plans = applyPlanCheck(judged, answers);
        const pick = drawOutcome(plans.filter(p => !p.rejected), answers.fit?.type === 'choice' ? answers.fit : null);

        const at = getChat().findIndex(m => m?.extra?.gf_uid === anchorUid);
        if (at < 0) return { ok: false, cancelled: true };
        const draft = { id: `d_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`, at, pick: pick?.id || '', plans };
        // Several drafts may hang on the same message, so they must not replace each other.
        // With nothing good in it, the next automatic draft waits a few replies.
        store.recordEntry(at, { module: MODULE, source: 'plan_draft', delta: { draft, ...(auto && !pick ? { rest: PLAN_REST } : {}) }, summary: 'Drafted story plans', replace: false });
        return { ok: true, plans: plans.length, picked: Boolean(pick), cutOff };
    }

    /** Single-flight: a click while a draft is running joins it. */
    function draft(opts) {
        if (running && drafting) return running;
        if (running) return running.then(() => draft(opts));
        drafting = true;
        return track(runDraft(opts).catch(err => {
            console.warn('[GameFramework] Story planner failed:', err);
            return { ok: false, error: `The planner call failed: ${err?.message || err}` };
        }));
    }

    function track(job) {
        running = job.finally(() => { running = null; drafting = false; onChanged?.(); });
        onChanged?.();
        return running;
    }

    // ── The running plan ───────────────────────────────────────────────────

    /** Where a result hangs; `null` once that reply is gone or another version of it is on screen. */
    function anchorAt(msgIndex, swipe = null) {
        const msg = getChat()[msgIndex];
        const uid = msg ? store.stamp(msg)?.uid : null;
        return uid ? { uid, swipe: swipe ?? swipeOf(msg) } : null;
    }
    const indexOf = (anchor) => getChat().findIndex(m => m?.extra?.gf_uid === anchor?.uid && swipeOf(m) === anchor.swipe);

    /**
     * Records a result. A second one for the same message (the Clerk ran again, or the reply was
     * continued) adds to the first instead of undoing what it found.
     */
    function record(anchor, source, delta, { raw = null, merge = '' } = {}) {
        const idx = indexOf(anchor);
        if (idx < 0) return;
        const before = merge && store.getActiveEntries(MODULE).find(e => e.source === source && e.uid === anchor.uid && e.delta?.[merge]?.key === delta[merge].key);
        store.recordEntry(idx, {
            module: MODULE,
            source,
            swipe: anchor.swipe,
            delta: before ? { ...delta, [merge]: { ...before.delta[merge], ...delta[merge] } } : delta,
            summary: 'Story plan',
            raw,
        });
    }

    const newestReply = () => getChat().findLastIndex(m => m && !m.is_user && !m.is_system);
    const isNewestReply = (msgIndex) => msgIndex >= 0 && msgIndex === newestReply();

    function recordPlayer(anchor, verdict, raw) {
        const run = current();
        if (!run || !verdict || !anchor) return;
        record(anchor, 'plan_player', { player: { key: run.key, ...verdict } }, { raw, merge: 'player' });
        const now = current();
        if (now?.phase !== 'open' || run.phase === 'open' || run.hold || !getConfig().modules?.notebook) return;
        // The invented fact is real from here on, so it must outlast the plan.
        store.recordEntry(indexOf(anchor), {
            module: 'notebook',
            source: 'plan_fact',
            swipe: anchor.swipe,
            delta: { addTruths: [{ truth: run.fact, hiddenFrom: ['PC'], when: 'The scene brings it out' }] },
            summary: 'Added a hidden truth',
        });
    }

    function recordJudge(anchor, verdict) {
        const run = current();
        if (run && verdict && anchor) record(anchor, 'plan_judge', { judge: { key: run.key, ...verdict } }, { merge: 'judge' });
    }

    /** The message the coming reply answers, or -1 when the player has said nothing new. */
    function answeredMessage(type) {
        const chat = getChat();
        let i = chat.length - 1;
        if (type === 'swipe') i -= 1;
        while (i >= 0 && chat[i]?.is_system) i -= 1;
        return type !== 'impersonate' && chat[i]?.is_user ? i : -1;
    }

    /** Fits what nobody has seen yet to where the story went. Hangs on the reply that called for it. */
    async function runRewrite(anchor) {
        const run = current();
        const chatId = getContext()?.chatId;
        if (!run || !chatId) return { ok: false };
        const canCommit = createChatCommitGuard(chatId, () => getContext()?.chatId);
        const messages = readMessages(indexOf(anchor) + 1);
        const seen = () => JSON.stringify([current()?.key, current()?.phase, current()?.rewrites, current()?.sent, current()?.hints]);
        const before = seen();
        const raw = await askPlanner('plan_rewrite', buildPlanRewriteMessages({
            run,
            storyContext: gatherStoryContext(getRuntime(), { maxChars: 3000, detailed: false, recentCount: 0 }),
            people: Object.values(knownPeople(store.getAllState())).map(p => p.name),
            messages,
            userName: userName(),
        }), canCommit);
        if (!canCommit()) return { ok: false, cancelled: true };
        let rewrite = readPlanRewrite(raw);
        if (!rewrite) {
            console.warn('[GameFramework] Story planner rewrite could not be read (spoilers):', raw);
            return { ok: false };
        }
        if (rewrite.fits !== false) {
            const [checked] = applyPlanCheck([{ ...run, ...rewrite, id: 'p1', rejected: '' }], await check([{ ...run, ...rewrite, id: 'p1', rejected: '' }], messages));
            if (!canCommit()) return { ok: false, cancelled: true };
            if (checked.rejected) return { ok: false };
        }
        // A hint went out while the planner was writing: the old hints are in use, so they stay.
        if (seen() !== before || (told?.key === run.key && told.sent)) return { ok: false, cancelled: true };
        record(anchor, 'plan_rewrite', { rewrite: { key: run.key, ...rewrite } });
        return { ok: true };
    }

    const start = (next) => ({ start: { key: `r_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`, ...next } });
    const edit = (delta, summary) => { store.recordUserEdit(MODULE, { delta, summary }); onChanged?.(); };

    return {
        isBusy: () => Boolean(running && drafting),
        draft: () => draft(),

        /** `rating` is 'yes', 'no' or '' to clear it. */
        rate: (draftId, planId, rating) => edit({ rate: { draft: draftId, plan: planId, rating } }, 'Rated a story plan'),

        // ── Player controls. They survive swipes and say nothing about the plan. ──
        setPaused: (paused) => edit({ pause: Boolean(paused) }, paused ? 'Paused story plans' : 'Resumed story plans'),
        drop({ avoidKind = false } = {}) {
            const run = state()?.run;
            if (run) edit({ close: { key: run.key, reason: 'dropped' }, ...(avoidKind ? { avoid: run.kind } : {}) }, 'Dropped the story plan');
        },
        allowAllKinds: () => edit({ allowAll: true }, 'Allowed all kinds of story plans'),
        use(draftId, planId) {
            const plan = state()?.drafts.find(d => d.id === draftId)?.plans.find(p => p.id === planId);
            if (!plan || plan.rejected) return;
            const delta = start({ draft: draftId, plan });
            delta.start.replace = true;
            edit(delta, 'Chose a story plan');
        },

        // ── Turn hooks ──
        reset() { told = null; holdOff = 0; },

        /** Before a reply: forgets what was read into a message the player has edited since. */
        beginTurn(type) {
            told = null;
            const idx = isOn() ? answeredMessage(type) : -1;
            const msg = getChat()[idx];
            const uid = msg?.extra?.gf_uid;
            if (!uid) return;
            const isStale = (e) => e.uid === uid && e.source === 'plan_player' && e.raw !== String(msg.mes || '');
            if (store.dropEntries(MODULE, isStale)) store.dropEntries('notebook', e => e.uid === uid && e.source === 'plan_fact');
        },

        /** True when the checks before (`type`) or after a reply should include the running plan. */
        asksBefore: (type) => Boolean(current()) && !isBlocked() && answeredMessage(type) >= 0,
        asksAfter: () => Boolean(current()) && !isBlocked(),

        onPlayerVerdict(verdict, type) {
            const idx = answeredMessage(type);
            if (idx >= 0) recordPlayer(anchorAt(idx), verdict, String(getChat()[idx].mes || ''));
        },

        /** What the prompt that just went out told the narrator. */
        onPromptSent(note) { told = note ? { key: note.key, sent: note.sent } : null; },

        /** Counts a narrator reply. */
        onReply(msgIndex) {
            const s = isOn() ? state() : null;
            if (!s || s.paused || isBlocked() || (!s.run && !s.rest && !s.moveRest) || !storyText(getChat()[msgIndex]?.mes)) return;
            record(anchorAt(msgIndex), 'plan_tick', { tick: told || { key: '', sent: '' } });
            told = null;
        },

        /** Decisions verdict on a reply. */
        onDecision(verdict, msgIndex, swipe) {
            if (isNewestReply(msgIndex)) recordJudge(anchorAt(msgIndex, swipe), verdict);
        },

        /** Clerk report, used while the Decisions model is off. */
        onClerkReport(report, msgIndex, swipe) {
            if (!report || getConfig().decisions?.enabled || !isNewestReply(msgIndex)) return;
            const { judge, player } = readPlanClerkReport(report);
            const anchor = anchorAt(msgIndex, swipe);
            recordJudge(anchor, judge);
            recordPlayer(anchor, player, null);
        },

        /** After the checks on a reply: starts the next plan, or keeps the running one up to date. */
        async afterReply(msgIndex, swipe = null) {
            const s = isOn() ? state() : null;
            if (!s || s.paused || isBlocked() || running) return;
            // A slow Clerk can finish after the next reply is already there. Then this hangs on that one.
            const newest = newestReply();
            const anchor = anchorAt(newest, newest === msgIndex ? swipe : null);
            if (!anchor || indexOf(anchor) < 0) return;
            if (!s.run) {
                if (s.rest) return;
                const next = waitingPlan(s, getChat().length);
                if (next) { record(anchor, 'plan_start', start(next)); return; }
            } else if (!needsRewrite(s.run)) return;

            if (holdOff > 0) { holdOff -= 1; return; }
            const res = await (s.run
                ? track(runRewrite(anchor).catch(err => { console.warn('[GameFramework] Story plan rewrite failed:', err); return { ok: false }; }))
                : draft({ auto: true }));
            if (!res.ok && !res.cancelled) holdOff = WAIT_AFTER_FAILURE;
        },
    };
}
