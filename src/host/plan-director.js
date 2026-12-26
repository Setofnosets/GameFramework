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
import { getLibraryCharacter, listLibraryCharacters } from './character-library.js';
import { adaptDraftToStory, draftToNpcInput, findNpcKeyForLibrary, formGroupInfo } from './card-importer.js';
import { libraryRecordToNpcRecord } from '../core/entities/character-library.js';
import { whoIs } from '../core/entities/names.js';
import { drawOutcome } from '../modules/defeat.js';
import {
    applyPlanCheck,
    buildCastingNote,
    buildPlanCheckRequest,
    buildPlanDraftMessages,
    buildPlanRewriteMessages,
    castableCharacters,
    collectLooseEnds,
    DEFAULT_PLANNING_CONFIG,
    drawPlanKinds,
    hasEnoughLooseEnds,
    judgePlans,
    knownPeople,
    lastPickedKind,
    NOT_CHECKED,
    previousPurposes,
    readPlanDraft,
    readPlanRewrite,
    resolvePlanningConfig,
    sourceHolds,
    usesLibrary,
} from '../modules/planning.js';
import {
    activeRun,
    asHint,
    betterPlan,
    emptyRunState,
    isNamedIn,
    isPlanningOn,
    isStale,
    needsRewrite,
    nextPlan,
    PLAN_REST,
    planScene,
    readPlanClerkReport,
    waitingPlans,
} from '../modules/plan-run.js';

const MODULE = 'planning';
const MESSAGES_READ = 20;
/**
 * Three plans take about 1,500 tokens, but a thinking model spends its thinking from the same limit,
 * and 16,000 has cut one off. Tried in order, since some models refuse a limit above their own maximum.
 */
const DRAFT_TOKENS = [32000, 16000];
const CHECK_TOKENS = 8000;
/** Fitting a character writes a whole dossier, which a thinking model does not always finish in the usual limit. */
const FIT_TOKENS = 16000;
/** Messages searched for the one a waiting plan grew from. */
const SOURCE_REACH = 150;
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
    let preparing = false; // `running` gets a waiting plan ready
    let told = null; // { key, sent }: what the latest prompt told the narrator
    let holdOff = 0;
    let choices = 0; // plans the player chose, so a slow one does not replace a later one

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

    /** Characters of the Library the next draft may cast. */
    function castable(settings = resolvePlanningConfig(getConfig()), storyText = '') {
        if (!usesLibrary(settings)) return [];
        const library = listLibraryCharacters();
        const all = store.getAllState();
        const sheets = [all.rpgSheet?.pc, ...Object.values(all.rpgSheet?.party || {})].map(u => u?.libraryId).filter(Boolean);
        const ctx = getContext();
        const mainAvatar = ctx?.characters?.[ctx?.characterId]?.avatar;
        const here = library.filter(r => sheets.includes(r.id) || findNpcKeyForLibrary(all.npcs?.records, r.id) || (mainAvatar && r.sourceCard?.avatar === mainAvatar));
        const taken = here.flatMap(r => [r.id, ...(formGroupInfo(r)?.members || []).map(m => m.id)]);
        return castableCharacters(library, { state: all, userName: userName(), taken, storyText, wishes: settings.wishes });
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
        const library = castable(settings, [storyContext, ...messages.map(m => m.text)].join('\n'));
        const raw = await askPlanner('plan_draft', buildPlanDraftMessages({
            looseEnds,
            library,
            storyContext,
            people: Object.values(people).map(p => p.name),
            userName: userName(),
            kinds,
            settings,
            previous: previousPurposes(all[MODULE]),
        }), canCommit);
        if (!canCommit()) return { ok: false, cancelled: true };
        const { plans: drafted, cutOff } = readPlanDraft(raw);
        const judged = judgePlans(drafted, { looseEnds, people, storyContext, userName: userName(), lastKind, kinds, settings, library });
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
        running = job.finally(() => { running = null; drafting = false; preparing = false; onChanged?.(); });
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

    /**
     * Gives characters from the Library a record of their own once the story has named them (`text`),
     * since the narrator may show a stranger first. What they are up to stays out of it until the
     * plan opens, because only then is it true.
     */
    function enterCast(anchor, { text = '', opened = false } = {}) {
        const run = activeRun(getConfig(), state());
        if (!run || !getConfig().modules?.npcs) return;
        const { records } = store.getState('npcs') || {};
        const isKnown = (c) => Boolean(findNpcKeyForLibrary(records, c.libraryId));
        const entering = run.cast.filter(c => c.card && (isKnown(c) ? opened : isNamedIn(text, c.name)));
        if (!entering.length) return;
        const adopt = entering.map(c => {
            const npc = draftToNpcInput(c.card, getLibraryCharacter(c.libraryId), 'fit', { includeGroup: false });
            npc.sourceCard = { ...npc.sourceCard, libraryId: c.libraryId };
            if (run.phase === 'open') return npc;
            const { goals, ...sections } = npc.sections || {};
            return { ...npc, agenda: '', hook: '', secrets: [], canonLock: [], sections };
        });
        // The opening may add to what this same reply brought in, so the two are kept apart.
        store.recordEntry(indexOf(anchor), {
            module: 'npcs',
            source: opened ? 'plan_cast_open' : 'plan_cast',
            swipe: anchor.swipe,
            delta: { adopt },
            summary: `${entering.map(c => c.name).join(', ')}: ${opened ? 'record filled in' : 'joined from the Character Library'}`,
        });
    }

    function recordPlayer(anchor, verdict, raw) {
        const run = current();
        if (!run || !verdict || !anchor) return;
        record(anchor, 'plan_player', { player: { key: run.key, ...verdict } }, { raw, merge: 'player' });
        const now = current();
        if (now?.phase !== 'open' || run.phase === 'open') return;
        enterCast(anchor, { opened: true });
        if (run.hold || !getConfig().modules?.notebook) return;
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

    const guardChat = () => { const chatId = getContext()?.chatId; return createChatCommitGuard(chatId, () => getContext()?.chatId); };
    /** The running plan as far as the page is concerned. Background work that takes a while must not undo a hint. */
    const seen = () => JSON.stringify([current()?.key, current()?.phase, current()?.rewrites, current()?.sent, current()?.hints]);
    const isTelling = (key) => told?.key === key && Boolean(told.sent);

    /**
     * New versions of the parts of a plan nobody has seen yet, made for where the story is now.
     *
     * @returns {Promise<{ rewrite?: object, over?: boolean }>} `over` when the plan no longer works; neither when the call failed
     */
    async function rewriteUnseen(run, messages, canCommit) {
        const raw = await askPlanner('plan_rewrite', buildPlanRewriteMessages({
            run,
            storyContext: gatherStoryContext(getRuntime(), { maxChars: 3000, detailed: false, recentCount: 0 }),
            people: Object.values(knownPeople(store.getAllState())).map(p => p.name),
            messages,
            userName: userName(),
        }), canCommit);
        if (!canCommit()) return {};
        const rewrite = readPlanRewrite(raw);
        if (!rewrite) {
            console.warn('[GameFramework] Story planner rewrite could not be read (spoilers):', raw);
            return {};
        }
        if (rewrite.fits === false) return { rewrite, over: true };
        const candidate = { ...run, ...rewrite, id: 'p1', rejected: '' };
        const [checked] = applyPlanCheck([candidate], await check([candidate], messages));
        return checked.rejected ? { over: checked.rejected !== NOT_CHECKED } : { rewrite };
    }

    /** Fits the running plan to where the story went. Hangs on the reply that called for it. */
    async function runRewrite(anchor) {
        const run = current();
        if (!run || !getContext()?.chatId) return { ok: false };
        const canCommit = guardChat();
        const before = seen();
        const { rewrite } = await rewriteUnseen(run, readMessages(indexOf(anchor) + 1), canCommit);
        if (!canCommit()) return { ok: false, cancelled: true };
        if (!rewrite) return { ok: false };
        // A hint went out while the planner was writing: the old hints are in use, so they stay.
        if (seen() !== before || isTelling(run.key)) return { ok: false, cancelled: true };
        record(anchor, 'plan_rewrite', { rewrite: { key: run.key, ...rewrite } });
        return { ok: true };
    }

    // ── The next plan ──────────────────────────────────────────────────────

    function waiting() {
        const all = store.getAllState();
        const config = getConfig();
        const messages = getChat().slice(-SOURCE_REACH).map(m => storyText(m?.mes));
        return waitingPlans(state(), { messageCount: getChat().length, holds: plan => sourceHolds(plan, { config, state: all, messages }) });
    }

    const needsCasting = (plan) => plan.cast.some(c => c.status === 'library' && !c.card);

    /** Adapts one character from the Library to this story and to their part in the plan. */
    async function fitCharacter(record, plan, part, canCommit) {
        const { portrait, sourceCard, ...baseDraft } = libraryRecordToNpcRecord(record);
        const steeringNote = buildCastingNote(plan, part, userName());
        for (const maxTokens of [FIT_TOKENS, 0]) {
            const { draft: fitted, storyHook, aiError } = await adaptDraftToStory(getRuntime(), { baseDraft, sourceText: record.sourceText, steeringNote, maxTokens, jobLabel: 'plan_cast' });
            if (!canCommit()) return null;
            if (!aiError) {
                // The importer repeats the hook in the notes, which are open to the narrator.
                const notes = String(fitted.notes || '').replace(`Story hook: ${storyHook}`, '').trim();
                return { ...fitted, notes, storyHook: '', hook: storyHook };
            }
            console.warn('[GameFramework] Story plan could not fit a Library character:', aiError);
        }
        return null;
    }

    /** Someone who cannot be fitted stays in the plan as a new person, with nothing but a name and a role. */
    async function castFromLibrary(plan, canCommit) {
        const cast = [];
        for (const c of plan.cast) {
            if (c.status !== 'library' || c.card) { cast.push(c); continue; }
            const { libraryId, ...person } = c;
            const known = whoIs(knownPeople(store.getAllState()), c.name);
            const record = known ? null : getLibraryCharacter(libraryId);
            const card = record ? await fitCharacter(record, plan, c, canCommit) : null;
            cast.push(card ? { ...c, card } : { ...person, status: known ? 'known' : 'new' });
        }
        return { ...plan, cast };
    }

    const needsPreparing = (next) => isStale(next, getChat().length) || needsCasting(next.plan);

    /** Starts a plan from the line that first has to be fitted to the story, or needs its characters. */
    async function prepareAndStart(anchor, next, { swap = false } = {}) {
        const canCommit = guardChat();
        const before = seen();
        const key = current()?.key;
        let { plan } = next;
        if (isStale(next, getChat().length)) {
            const { rewrite, over } = await rewriteUnseen({ ...plan, rewrites: 0, hints: plan.hints.map(h => ({ ...asHint(h), state: '' })) }, readMessages(indexOf(anchor) + 1), canCommit);
            if (!canCommit()) return { ok: false, cancelled: true };
            if (over) {
                // The next reply tries the one after it.
                record(anchor, 'plan_gone', { gone: { draft: next.draft, plan: plan.id } });
                return { ok: false, cancelled: true };
            }
            if (!rewrite) return { ok: false };
            plan = { ...plan, hints: rewrite.hints, routes: rewrite.routes.length ? rewrite.routes : plan.routes, firstMove: rewrite.firstMove || plan.firstMove, mood: rewrite.mood || plan.mood };
        }
        plan = await castFromLibrary(plan, canCommit);
        // The player may have started, dropped or ruled one out in the meantime, or the running one has shown a hint.
        const isInLine = () => waiting().some(w => w.draft === next.draft && w.plan.id === plan.id);
        if (!canCommit() || state().paused || seen() !== before || (swap && isTelling(key)) || !isInLine()) return { ok: false, cancelled: true };
        record(anchor, 'plan_start', start({ draft: next.draft, plan, ...(swap ? { swap: true } : {}) }));
        return { ok: true };
    }

    const prepare = (job) => {
        preparing = true;
        return track(job().catch(err => { console.warn('[GameFramework] Story plan could not be made ready:', err); return { ok: false }; }));
    };

    const start = (next) => ({ start: { key: `r_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`, ...next } });
    const edit = (delta, summary) => { store.recordUserEdit(MODULE, { delta, summary }); onChanged?.(); };

    return {
        isBusy: () => Boolean(running && drafting),
        isPreparing: () => Boolean(running && preparing),
        /** Plans in line, as `{ draft, plan }`. */
        waiting,
        /** How many characters of the Library a plan could bring in. */
        castableCount: () => castable({ ...DEFAULT_PLANNING_CONFIG }).length,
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
            const { at } = state().drafts.find(d => d.id === draftId);
            // One that is out of date still starts at once. Its unseen parts are written again after the next reply.
            const begin = (ready) => edit(start({ draft: draftId, plan: ready, replace: true, ...(isStale({ at }, getChat().length) ? { stale: true } : {}) }), 'Chose a story plan');
            const choice = ++choices;
            if (!needsCasting(plan)) { begin(plan); return; }
            const canCommit = guardChat();
            const job = async () => {
                const ready = await castFromLibrary(plan, canCommit);
                if (canCommit() && choice === choices) begin(ready);
                return { ok: true };
            };
            if (!running) { prepare(job); return; }
            preparing = true;
            running.then(() => prepare(job));
            onChanged?.();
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
            const isOutdated = (e) => e.uid === uid && e.source === 'plan_player' && e.raw !== String(msg.mes || '');
            if (store.dropEntries(MODULE, isOutdated)) {
                store.dropEntries('notebook', e => e.uid === uid && e.source === 'plan_fact');
                store.dropEntries('npcs', e => e.uid === uid && e.source === 'plan_cast_open');
            }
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
            const anchor = anchorAt(msgIndex);
            record(anchor, 'plan_tick', { tick: told || { key: '', sent: '' } });
            told = null;
            enterCast(anchor, { text: storyText(getChat()[msgIndex].mes) });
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
            if (!s.run && s.rest) return;
            const now = {
                scene: planScene(getConfig(), store.getAllState()),
                recentText: readMessages(newest + 1).slice(-4).map(m => m.text).join('\n'),
                messageCount: getChat().length,
            };
            const next = s.run ? betterPlan(s, waiting(), now) : nextPlan(s, waiting(), now);
            const swap = Boolean(s.run);
            if (next && !needsPreparing(next)) {
                record(anchor, 'plan_start', start({ draft: next.draft, plan: next.plan, ...(swap ? { swap } : {}) }));
                return;
            }
            if (!next && s.run && !needsRewrite(s.run)) return;

            if (holdOff > 0) { holdOff -= 1; return; }
            const res = await (next ? prepare(() => prepareAndStart(anchor, next, { swap }))
                : s.run ? track(runRewrite(anchor).catch(err => { console.warn('[GameFramework] Story plan rewrite failed:', err); return { ok: false }; }))
                    : draft({ auto: true }));
            if (!res.ok && !res.cancelled) holdOff = WAIT_AFTER_FAILURE;
        },
    };
}
