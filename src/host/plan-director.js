/**
 * Story planner (docs/planning-roadmap.md), step 1: drafts three plans, checks them against the
 * rules and picks one. The result is only stored for the viewer; the narrator never sees it.
 *
 * It reads the chat up to the player's last message and hangs the draft there, so swiping the
 * newest reply does not throw the draft away.
 */

import { getContext, sendLlmRequest, name1 } from './st.js';
import { createChatCommitGuard } from './pass-affinity.js';
import { gatherStoryContext } from './story-context.js';
import { drawOutcome } from '../modules/defeat.js';
import {
    applyPlanCheck,
    buildPlanCheckRequest,
    buildPlanDraftMessages,
    collectLooseEnds,
    drawPlanKinds,
    hasEnoughLooseEnds,
    isPlanningOn,
    judgePlans,
    knownPeople,
    lastPickedKind,
    previousPurposes,
    readPlanDraft,
    resolvePlanningConfig,
} from '../modules/planning.js';

const MODULE = 'planning';
const MESSAGES_READ = 20;
/** Three plans take about 1,500 tokens, but a thinking model spends its thinking from the same limit. */
const DRAFT_TOKENS = 16000;
const CHECK_TOKENS = 8000;

/** Story text only: no thinking, no offered choices (the player may never have taken them), no markup. */
function storyText(mes) {
    return String(mes || '')
        .replace(/<(think(?:ing)?|thought)>[\s\S]*?<\/\1>/gi, '')
        .replace(/<choices\b[^>]*>[\s\S]*?(?:<\/choices\s*>|$)/gi, '')
        .replace(/<[^>]+>/g, '')
        .trim();
}

export function createPlanDirector({ store, getConfig, getRuntime, stampLastUser, onChanged }) {
    let running = null;

    async function run() {
        const cfg = getConfig();
        if (cfg.enabled === false || !isPlanningOn(cfg)) return { ok: false, error: 'Story Plans is turned off.' };
        const chatId = getContext()?.chatId;
        const chat = getContext()?.chat || [];
        const anchorIndex = chat.findLastIndex(m => m?.is_user);
        if (!chatId || anchorIndex < 0) return { ok: false, error: 'Send a message first, so there is a story to plan for.' };

        const messages = chat.slice(0, anchorIndex + 1)
            .map((m, index) => ({ index, name: m?.name || (m?.is_user ? 'Player' : 'Narrator'), isUser: Boolean(m?.is_user), text: m?.is_system ? '' : storyText(m?.mes) }))
            .filter(m => m.text)
            .slice(-MESSAGES_READ);
        const state = store.getAllState();
        const looseEnds = collectLooseEnds({ config: cfg, state, messages });
        if (!hasEnoughLooseEnds(looseEnds)) return { ok: false, error: 'The story has too few loose ends yet. Play a little further and try again.' };

        const settings = resolvePlanningConfig(cfg);
        const lastKind = lastPickedKind(state[MODULE]);
        const kinds = drawPlanKinds(settings, lastKind);
        if (!kinds.length) return { ok: false, error: 'Every kind of plan is set to Never. Allow at least one in the Plans tab.' };

        stampLastUser();
        const anchorUid = store.stamp(chat[anchorIndex])?.uid;
        const canCommit = createChatCommitGuard(chatId, () => getContext()?.chatId);
        const userName = name1 || getContext()?.name1 || 'the player';
        const people = knownPeople(state);
        const runtime = getRuntime();

        const draftMessages = buildPlanDraftMessages({
            looseEnds,
            storyContext: gatherStoryContext(runtime, { maxChars: 5000, detailed: true, recentCount: 0 }),
            people: Object.values(people).map(p => p.name),
            userName,
            kinds,
            settings,
            previous: previousPurposes(state[MODULE]),
        });
        runtime.clerk?.logPrompt?.('plan_draft', draftMessages);
        const ask = (maxTokens) => sendLlmRequest({
            profileId: cfg.workers?.overrides?.planner || cfg.workers?.defaultClerkProfileId || '',
            messages: draftMessages,
            maxTokens,
        });
        const workerTokens = Math.max(4000, Number(cfg.workers?.maxTokens) || 0);
        // Some models refuse a limit above their own maximum, so a failed call gets one try with the usual one.
        const raw = await ask(Math.max(DRAFT_TOKENS, workerTokens)).catch((err) => {
            if (!canCommit()) throw err;
            return ask(workerTokens);
        });
        if (!canCommit()) return { ok: false, cancelled: true };
        const { plans: drafted, cutOff } = readPlanDraft(raw);
        const judged = judgePlans(drafted, { looseEnds, people, userName, lastKind, kinds, settings });
        if (!judged.length) {
            console.warn('[GameFramework] Story planner answer without a usable plan (spoilers):', raw);
            return {
                ok: false,
                error: cutOff
                    ? 'The planner\'s answer stopped before a plan was finished. Thinking models can use up their token limit this way. Try again, or pick another model for the Story Planner under Workers & Connections.'
                    : 'The planner\'s answer could not be read. Try again.',
            };
        }

        const request = buildPlanCheckRequest(judged, { userName, recentText: messages.slice(-4).map(m => m.text).join('\n'), boldness: settings.boldness });
        let answers = {};
        if (Object.keys(request.questions).length) {
            const res = await runtime.decisions.runDecisionsRequest({ job: 'plan_check', ...request, sessionId: chatId, maxTokens: CHECK_TOKENS });
            answers = res?.ok ? res.answers : {};
        }
        if (!canCommit()) return { ok: false, cancelled: true };
        const plans = applyPlanCheck(judged, answers);
        const pick = drawOutcome(plans.filter(p => !p.rejected), answers.fit?.type === 'choice' ? answers.fit : null);

        const at = (getContext()?.chat || []).findIndex(m => m?.extra?.gf_uid === anchorUid);
        if (at < 0) return { ok: false, cancelled: true };
        const draft = { id: `d_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`, at, pick: pick?.id || '', plans };
        // Several drafts may hang on the same message, so they must not replace each other.
        store.recordEntry(at, { module: MODULE, source: 'plan_draft', delta: { draft }, summary: 'Drafted story plans', replace: false });
        return { ok: true, plans: plans.length, picked: Boolean(pick), cutOff };
    }

    return {
        isBusy: () => Boolean(running),

        /** Single-flight: a second click while a draft is running joins it. */
        draft() {
            if (running) return running;
            running = run()
                .catch(err => {
                    console.warn('[GameFramework] Story planner failed:', err);
                    return { ok: false, error: `The planner call failed: ${err?.message || err}` };
                })
                .finally(() => { running = null; onChanged?.(); });
            onChanged?.();
            return running;
        },

        /** `rating` is 'yes', 'no' or '' to clear it. */
        rate(draftId, planId, rating) {
            store.recordUserEdit(MODULE, { delta: { rate: { draft: draftId, plan: planId, rating } }, summary: 'Rated a story plan' });
            onChanged?.();
        },
    };
}
