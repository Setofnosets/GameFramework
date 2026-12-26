/**
 * The running story plan (docs/planning-roadmap.md, steps 2 to 4). One plan at a time; the narrator
 * gets one small step of it, never the whole. The good plans that were not picked wait their turn.
 *
 *   hinting -> its hints are placed in the story, one by one
 *   ready   -> enough hints are on the page; the player may pick one up
 *   offered -> the player did not, so the story brought the matter to them, once
 *   open    -> the player took it up: the narrator learns the hidden fact and plays the situation
 *
 * Results of a reply hang on that reply and results of a message on that message, so a swipe
 * undoes a hint. Pure JS — zero DOM/SillyTavern dependencies.
 */

import { namedIn, whoIs } from '../core/entities/names.js';
import { isDefeatOn } from './defeat.js';
import { isNarratedCombatOn } from './narrated-combat.js';

const HINTS_NEEDED = { small: 1, medium: 2 };
/** Replies a plan gets to place its hints, to be picked up once they are placed, and to play out. */
const HINT_WINDOW = { small: 10, medium: 30 };
const READY_WINDOW = 20;
const OFFERED_WINDOW = 6;
const OPEN_WINDOW = 6;
/** Replies without a new hint after: one was shown, one was ignored, nobody could tell, all needed ones are shown. */
const QUIET = { shown: 3, missed: 5, unsure: 3, ready: 6 };
/** Times a hint is offered before the narrator's silence counts as a no. */
const MAX_TRIES = 3;
const MAX_REFUSALS = 2;
/** The first move: `sent` holds this instead of a hint's id. */
const MOVE = 'move';
/** Replies the player gets to follow a hint before the story may make the first move. */
const MOVE_AFTER = 6;
const MAX_MOVE_TRIES = 2;
/** Replies between two first moves, across plans. */
const MOVE_REST = 20;
/** Replies in which the narrator is told not to bring back what the player turned away. */
const KEEP_AWAY = 3;
/** Replies between two plans. */
export const PLAN_REST = 5;
/** The planner rewrites what is not on the page yet when no hint suits the scene, or after a while. */
const IDLE_BEFORE_REWRITE = 5;
const REWRITE_AFTER = 15;
const MAX_REWRITES = 3;
const MAX_CLOSED = 10;
/** Replies after a hint in which the player may ask about it without naming anyone. */
const HINT_FRESH_FOR = 5;
/** After this many messages a waiting plan is fitted to the story again before it starts. */
const DRAFT_FRESH_FOR = 20;
/** After this many messages it is given up. Long, since it waits for whole plans to play out. */
const WAITS_FOR = 120;
const MAX_WAITING = 3;

const YES = 0.6;
/** A subtle hint scores low, and missing one makes the narrator tell it twice. Replies without it score far below this. */
const SHOWN_YES = 0.4;
/** A first move that breaks into something is worse than one that waits. */
const BUSY_YES = 0.5;

export const PLAN_ENDINGS = {
    done: 'Played out',
    refused: 'You turned it away',
    broken: 'No longer fits the story',
    expired: 'Time ran out',
    dropped: 'Dropped by you',
    replaced: 'Replaced by you',
};

export const isPlanningOn = (config) => Boolean(config?.modules?.planning);

export const clip = (s, n) => {
    const t = String(s ?? '').replace(/\s+/g, ' ').trim();
    return t.length > n ? `${t.slice(0, n - 1).trimEnd()}…` : t;
};
/** Longest text of a loose end; a held-back fact is recognised by it. */
export const SOURCE_LENGTH = 300;

/** Hints were plain text in drafts made before plans could run. */
export const asHint = (h) => (typeof h === 'string' ? { text: h, question: '', needs: '' } : { text: h?.text || '', question: h?.question || '', needs: h?.needs || '' });

/** The plan at work right now, or null while there is none, it is paused or the module is off. */
export const activeRun = (config, state) => (isPlanningOn(config) && state?.run && !state.paused ? state.run : null);
export const shownHints = (run) => (run?.hints || []).filter(h => h.state === 'shown');
export const hintsNeeded = (run) => HINTS_NEEDED[run?.size] || 1;

/** Fights, their aftermath and defeats have the story to themselves. */
export function isPlanBlocked({ config, state = {}, combatBoardActive = false, pendingCombatOutcome = null } = {}) {
    return Boolean(combatBoardActive || pendingCombatOutcome
        || (isDefeatOn(config) && state.defeat?.active)
        || (state.narratedCombat?.active && isNarratedCombatOn(config, { combatBoardActive })));
}

// ── Life of a plan ─────────────────────────────────────────────────────────

export const emptyRunState = () => ({
    run: null,
    rest: 0, // replies until the next plan may start
    moveRest: 0, // replies until the story may make a first move again
    away: null, // { event, left }: a first move the player just turned away, and for how many replies to keep it away
    paused: false,
    avoid: [], // kinds the player does not want in this chat
    closed: [], // { draft, plan, kind, reason, hints }, oldest first
    stepped: [], // plans that gave up their place to one that suited the scene; they do not take one that way
});

const newRun = ({ key, draft, plan, replace = false, stale = false }) => ({
    key,
    draft,
    plan: plan.id,
    chosen: replace, // by the player, so nothing but the player takes its place
    kind: plan.kind,
    size: plan.size,
    want: plan.want || '',
    purpose: plan.purpose,
    fact: plan.fact,
    hold: plan.hold || '', // the exact text elsewhere in the story's records that gives the fact away
    cast: plan.cast || [],
    mood: plan.mood || '',
    routes: plan.routes || [],
    firstMove: plan.firstMove || '',
    hints: (plan.hints || []).map((h, i) => ({ id: `h${i + 1}`, ...asHint(h), state: '' })), // '' | 'shown' | 'skipped'
    phase: 'hinting',
    replies: 0, // in this phase
    quiet: 0,
    idle: 0, // replies in a row that could have had a hint, but none suited the scene
    age: stale ? REWRITE_AFTER : 0, // replies since the hints were written
    sinceHint: 0, // replies since the last one was shown
    rewrites: 0,
    sent: '', // what the latest reply was asked to show: a hint's id or MOVE
    tries: 0,
    react: 0, // 2: the player has not answered the last hint yet; 1: they just did
    refusals: 0,
    moveTries: 0,
    moved: false, // the first move is on the page
    lull: '', // a natural break: 'now', judged on the player's message, or 'before', on the reply it answers
    mayMove: false, // the story may make the first move at the next natural break
});

/** The player had time to follow a hint and did not, but never turned one away either. */
const isMoveDue = ({ run, moveRest }) => run.phase === 'ready' && Boolean(run.firstMove) && !run.sent && !run.quiet
    && run.sinceHint >= MOVE_AFTER && !run.refusals && run.moveTries < MAX_MOVE_TRIES && !moveRest;

/** From here on nothing of the plan is still waiting to be written into the story. */
const isTold = (run) => run.phase === 'offered' || run.phase === 'open';

const planKey = (draft, plan) => `${draft}/${plan}`;
/** Before its first hint a plan can still give up its place without the player noticing anything. */
const canStepBack = (run) => run?.phase === 'hinting' && !run.chosen && !run.sent && !shownHints(run).length;

/** Applies one journal entry to a cloned module state. Returns what changed, without spoilers. */
export function applyRunDelta(state, delta) {
    const applied = [];
    const drafted = ({ draft, plan }) => state.drafts?.find(d => d.id === draft)?.plans.find(p => p.id === plan);
    const close = (reason) => {
        const r = state.run;
        // `closed` only remembers the latest ones, and a plan must never come around twice.
        const plan = drafted(r);
        if (plan) plan.used = true;
        state.closed = [...state.closed, { draft: r.draft, plan: r.plan, kind: r.kind, reason, hints: [...shownHints(r).map(h => h.text), ...(r.moved ? [r.firstMove] : [])] }].slice(-MAX_CLOSED);
        state.run = null;
        state.rest = PLAN_REST;
        applied.push('Story plan ended');
    };
    const setPhase = (phase) => { state.run.phase = phase; state.run.replies = 0; };

    if (delta.pause !== undefined) {
        state.paused = Boolean(delta.pause);
        applied.push(state.paused ? 'Paused story plans' : 'Resumed story plans');
    }
    if (delta.avoid) state.avoid = [...new Set([...state.avoid, delta.avoid])];
    if (delta.allowAll) state.avoid = [];
    if (delta.rest !== undefined && !state.run) state.rest = Math.max(state.rest, Number(delta.rest) || 0);

    if (delta.gone) {
        const plan = drafted(delta.gone);
        if (plan) plan.gone = true;
    }

    if (delta.start?.plan) {
        if (state.run && delta.start.replace) close('replaced');
        // Nothing of it was on the page yet, so it goes back in line instead of ending.
        if (canStepBack(state.run) && delta.start.swap) {
            state.stepped = [...(state.stepped || []), planKey(state.run.draft, state.run.plan)];
            state.run = null;
        }
        if (!state.run) {
            state.run = newRun(delta.start);
            state.rest = 0;
            applied.push('Story plan started');
        }
    }

    if (delta.tick) {
        const run = state.run;
        state.moveRest = Math.max(0, (state.moveRest || 0) - 1);
        if (state.away) state.away = state.away.left > 1 ? { ...state.away, left: state.away.left - 1 } : null;
        if (!run) state.rest = Math.max(0, state.rest - 1);
        else {
            const wasQuiet = run.quiet > 0;
            run.replies += 1;
            run.age += 1;
            run.sinceHint += 1;
            run.quiet = Math.max(0, run.quiet - 1);
            run.react = Math.max(0, run.react - 1);
            const previous = run.hints.find(h => h.id === run.sent);
            // Offered often enough, and nobody could say whether it ever showed up.
            if (previous && run.tries >= MAX_TRIES) { previous.state = 'skipped'; run.tries = 0; }
            // Nobody could say whether the first move showed up, and trying again could bring the same visitor twice.
            if (run.sent === MOVE) run.moveTries = MAX_MOVE_TRIES;
            run.lull = '';
            const sent = delta.tick.key === run.key ? delta.tick.sent : '';
            const hint = sent && run.hints.find(h => h.id === sent && !h.state);
            run.sent = hint?.id || '';
            if (sent === MOVE && run.phase === 'ready') {
                run.sent = MOVE;
                run.moveTries += 1;
                run.quiet = QUIET.unsure;
            } else if (hint) {
                run.tries += 1;
                run.idle = 0;
                run.quiet = QUIET.unsure; // until a check says more
            } else if (!wasQuiet && run.phase === 'hinting') run.idle += 1;

            const limit = { open: OPEN_WINDOW, offered: OFFERED_WINDOW, ready: READY_WINDOW }[run.phase] || HINT_WINDOW[run.size] || HINT_WINDOW.small;
            // The last reply may still show what it was given, so it is judged first.
            if (run.replies >= limit && !run.sent) close(run.phase === 'open' ? 'done' : 'expired');
            else if (run.replies > limit) close('expired');
        }
    }

    const same = (part) => part && state.run && part.key === state.run.key;

    if (same(delta.judge)) {
        const run = state.run;
        const { shown, broken, resolved, lull } = delta.judge;
        const hint = run.hints.find(h => h.id === run.sent);
        if (run.phase === 'open') {
            if (resolved) close('done');
        } else {
            if (lull) run.lull = 'before';
            if (run.sent === MOVE && shown !== undefined) {
                run.sent = '';
                if (shown) {
                    run.moved = true;
                    run.quiet = 0;
                    state.moveRest = MOVE_REST;
                    setPhase('offered');
                    applied.push('Story plan: first move made');
                }
            } else if (hint && shown === true) {
                hint.state = 'shown';
                Object.assign(run, { sent: '', tries: 0, react: 2, sinceHint: 0, quiet: QUIET.shown });
                applied.push('Story plan: hint shown');
                if (run.phase === 'hinting' && shownHints(run).length >= hintsNeeded(run)) {
                    setPhase('ready');
                    run.quiet = QUIET.ready;
                }
            } else if (hint && shown === false) {
                run.quiet = 0;
                run.sent = '';
                if (run.tries >= MAX_TRIES) { hint.state = 'skipped'; run.tries = 0; }
            }
            if (broken) close('broken');
        }
    }

    if (same(delta.player) && state.run.phase !== 'open') {
        const run = state.run;
        const { route, reaction, lull } = delta.player;
        const offered = run.phase === 'offered';
        run.react = 0;
        if (lull !== undefined) run.lull = lull ? 'now' : '';
        if (reaction === 'away') {
            run.refusals += 1;
            run.quiet = Math.max(run.quiet, QUIET.missed);
            // The story asked once, and the answer was no.
            if (offered) state.away = { event: run.firstMove, left: KEEP_AWAY };
            if (offered || run.refusals >= MAX_REFUSALS) close('refused');
        } else if ((route && shownHints(run).length) || (offered && reaction === 'follows')) {
            setPhase('open');
            Object.assign(run, { sent: '', quiet: 0 });
            applied.push('Story plan opened');
        } else if (reaction === 'none') run.quiet = Math.max(run.quiet, QUIET.missed);
        else if (reaction === 'follows') run.quiet = Math.min(run.quiet, 1);
    }

    if (same(delta.rewrite) && !isTold(state.run)) {
        const run = state.run;
        const { fits, hints = [], routes = [], firstMove, mood } = delta.rewrite;
        if (fits === false) close('broken');
        else {
            run.rewrites += 1;
            const fresh = hints.map((h, i) => ({ id: `r${run.rewrites}h${i + 1}`, ...asHint(h), state: '' }));
            if (fresh.length) run.hints = [...run.hints.filter(h => h.state), ...fresh];
            if (routes.length) run.routes = routes;
            if (firstMove) run.firstMove = firstMove;
            if (mood) run.mood = mood;
            Object.assign(run, { idle: 0, age: 0, tries: 0, sent: '' });
            applied.push('Story plan adjusted');
        }
    }

    if (same(delta.close)) close(PLAN_ENDINGS[delta.close.reason] ? delta.close.reason : 'dropped');
    if (state.run) state.run.mayMove = isMoveDue(state);
    return applied;
}

/**
 * The plans in line: what the drafts left over, plus the pick of a draft that has not started yet.
 * `holds(plan)` says whether what a plan grew from is still there. The player's favourites and the
 * newest drafts come first when there are more than fit.
 *
 * @returns {Array<{ draft: string, at: number, isPick: boolean, plan: object }>}
 */
export function waitingPlans(state, { messageCount = 0, holds = () => true } = {}) {
    const used = new Set([state?.run, ...(state?.closed || [])].filter(Boolean).map(r => planKey(r.draft, r.plan)));
    const avoid = state?.avoid || [];
    const line = [...(state?.drafts || [])].reverse()
        .filter(d => messageCount - d.at <= WAITS_FOR)
        .flatMap(d => [...d.plans]
            .filter(p => !p.rejected && !p.gone && !p.used && p.rating !== 'no' && !avoid.includes(p.kind) && !used.has(planKey(d.id, p.id)))
            .sort((a, b) => (b.id === d.pick) - (a.id === d.pick))
            .map(plan => ({ draft: d.id, at: d.at, isPick: plan.id === d.pick, plan })));
    line.sort((a, b) => (b.plan.rating === 'yes') - (a.plan.rating === 'yes'));
    const waiting = [];
    for (const w of line) if (waiting.length < MAX_WAITING && holds(w.plan)) waiting.push(w);
    return waiting;
}

/** A plan drafted this long ago has to be fitted to the story again before it starts. */
export const isStale = (waiting, messageCount) => messageCount - waiting.at > DRAFT_FRESH_FOR;

/** To look someone up by name: "Dame Oriel Vance" is also found as "Oriel". */
export function callNames(name) {
    const parts = String(name || '').trim().split(/\s+/);
    const rest = parts.slice(1).join(' ');
    return { name, aliases: parts.length > 2 && /^\p{Lu}/u.test(rest) ? [rest] : [] };
}
export const isNamedIn = (text, name) => Boolean(name) && namedIn(text, { c: callNames(name) }).length > 0;

/** Someone the plan brings along, so nobody has to wait until they are in the scene. */
const isNewHere = (c) => c.status === 'new' || c.status === 'library';

/** 2: someone the plan is about is in the scene. 1: they are being talked about, or it only needs new people. 0: elsewhere. */
function nearness(plan, { scene = { present: {} }, recentText = '' } = {}) {
    const people = (plan.cast || []).filter(c => !isNewHere(c));
    if (!people.length) return 1;
    if (people.flatMap(c => [c.name, ...descriptionForms(c.as)]).some(f => f && whoIs(scene.present, f))) return 2;
    const text = String(recentText || '').toLowerCase();
    const talkedAbout = people.some(c => isNamedIn(text, c.name))
        || people.some(c => descriptionForms(c.as).some(f => text.includes(f.toLowerCase())));
    return talkedAbout ? 1 : 0;
}

/** Which plan in line goes next, from the first rule that tells two of them apart. */
export function nextPlan(state, line, { messageCount = 0, ...now } = {}) {
    const lastKind = state?.closed?.at(-1)?.kind;
    const rank = (w) => [
        w.plan.rating === 'yes',
        w.plan.source?.type === 'unexplained detail', // it explains a hint that is already on the page
        w.isPick && !isStale(w, messageCount),
        nearness(w.plan, now),
        w.plan.kind !== lastKind,
        w.isPick,
    ].map(Number);
    const ranked = line.map(w => ({ w, r: rank(w) }));
    ranked.sort((a, b) => { const i = a.r.findIndex((v, n) => v !== b.r[n]); return i < 0 ? 0 : b.r[i] - a.r[i]; });
    return ranked[0]?.w || null;
}

/**
 * A plan in line that suits the scene when the running one has not found a place for its first hint.
 * A plan takes over this way only once, so two of them cannot keep trading places.
 */
export function betterPlan(state, line, now = {}) {
    const run = state?.run;
    if (!canStepBack(run) || run.quiet || run.idle < IDLE_BEFORE_REWRITE || nearness(run, now)) return null;
    return nextPlan(state, line.filter(w => nearness(w.plan, now) === 2 && !(state.stepped || []).includes(planKey(w.draft, w.plan.id))), now);
}

/** True when the parts of the plan that are not on the page yet should be written again. */
export function needsRewrite(run) {
    if (!run || isTold(run) || run.rewrites >= MAX_REWRITES) return false;
    if (run.age >= REWRITE_AFTER) return true;
    return run.phase === 'hinting' && (run.idle >= IDLE_BEFORE_REWRITE || !run.hints.some(h => !h.state));
}

// ── What the narrator gets ─────────────────────────────────────────────────

/**
 * Who is in the scene. `known` is false when nobody can tell: World State is off, or has no one on
 * record yet, since the Clerk skips it while little changes.
 */
export function planScene(config, state = {}) {
    const cast = config?.modules?.world ? Object.values(state.world?.cast || {}).filter(c => c?.name) : [];
    const known = cast.length > 0;
    const present = known
        ? cast.filter(c => (c.presence === 'present' || c.presence === 'remote')).map(c => ({ name: c.name, aliases: c.aliases }))
        : [];
    return { known, present: Object.fromEntries(present.map((c, i) => [`c${i}`, c])) };
}

/** Quotation marks, or a dash that opens a line of dialogue. */
const SPEECH = /["\u201C\u201D\u201E\u00AB\u00BB\u300C\u300D\u300E\u300F]|^\s*[\u2014\u2013-]\s*\S/m;
const asNote = (lines) => {
    const body = lines.filter(Boolean);
    return body.length ? `<Story_Note>\nPrivate note for the narrator. Never mention it.\n${body.join('\n')}\n</Story_Note>` : '';
};
const openQuestions = (run) => shownHints(run).map(h => h.question || `the meaning of this detail: "${h.text}"`);
const personLabel = (c) => {
    const role = [c.as && `called "${c.as}" so far`, c.role !== c.name && c.role].filter(Boolean).join('; ').replace(/\.$/, '');
    return c.name ? `${c.name}${role ? ` (${role})` : ''}` : role;
};

/** As many whole sentences as fit, or whole words when the first one is too long already. */
function firstPart(text, max) {
    const all = String(text || '').replace(/\s+/g, ' ').trim();
    if (all.length <= max) return all.replace(/[.\s]+$/, '');
    const cut = all.slice(0, max);
    const end = cut.search(/[.!?][^.!?]*$/);
    return cut.slice(0, end > 0 ? end : Math.max(cut.lastIndexOf(' '), 1)).replace(/[,;:.\s]+$/, '');
}

/** How a character from the player's Library looks and talks, as far as anybody can tell by meeting them. */
const cardLine = ({ name, card }) => {
    const parts = [['', card.role, 120], ['Looks: ', card.appearance, 300], ['Manner: ', card.personality, 240], ['Voice: ', card.voice, 160]]
        .map(([label, text, max]) => (firstPart(text, max) ? `${label}${firstPart(text, max)}.` : ''));
    return `About ${name}: ${parts.filter(Boolean).join(' ')}`;
};

/**
 * Ways to look up a description such as "the stablehand": as it is, and without its first word,
 * since the story may say "a stablehand" and the trackers just "Stablehand".
 */
export function descriptionForms(as) {
    const all = String(as || '').trim();
    const rest = all.split(/\s+/).slice(1).join(' ');
    return [all, rest].filter(Boolean);
}

/**
 * This turn's private note for the narrator: a hint to place, the first move, what must stay
 * unexplained, or, once open, the situation itself. `sent` says which hint or that it is the move.
 *
 * @returns {{ text: string, key: string, sent: string } | null}
 */
export function buildPlanNote(run, { scene = { known: false, present: {} }, recentText = '', userText = '', userName = '{{user}}' } = {}) {
    if (!run) return null;
    const u = userName || '{{user}}';
    const lines = [];
    let sent = '';

    if (run.phase === 'open') {
        lines.push(
            `This is true and now part of the story: ${run.fact}`,
            run.want ? `Behind it: ${run.want}` : '',
            `The situation: ${run.purpose}`,
            run.cast.length ? `People in it: ${run.cast.map(personLabel).filter(Boolean).join('; ')}.` : '',
            ...run.cast.filter(c => c.card).map(cardLine),
            `Let it come up through what ${u} is doing right now, or carry on with it if it is already on the page. What is hidden comes out only as far as the scene earns it.${run.mood ? ` Mood: ${run.mood}.` : ''}`,
            `How it turns out is up to ${u}. Do not decide what they do or feel, and do not settle it for them.`,
        );
    } else {
        // The plan may have named someone the story only describes, so that name alone says nothing yet.
        const unnamed = run.cast.filter(c => c.as);
        const isHere = (name) => [name, ...unnamed.filter(c => c.name === name).flatMap(c => descriptionForms(c.as))].some(n => whoIs(scene.present, n));
        const comesAlong = (name) => run.cast.some(c => isNewHere(c) && whoIs({ c: callNames(c.name) }, name));
        const suits = (h) => !h.needs || !scene.known || isHere(h.needs) || comesAlong(h.needs);
        const offered = run.phase === 'offered';
        // A break judged on the reply says nothing about what the player does next. Starting a talk is easy to see.
        const move = Boolean(run.mayMove && run.lull) && !(run.lull === 'before' && SPEECH.test(userText));
        const hint = offered || move || run.quiet ? null : run.hints.find(h => !h.state && suits(h));
        if (offered) {
            lines.push(`This has come to ${u}: ${run.firstMove}`, `It is theirs to take up, refuse or ignore. Do not press it on them, and do not settle it for them. If they turn it away or pay it no attention, it leaves quietly by itself and does not come back.`);
        } else if (move) {
            sent = MOVE;
            lines.push(`Let this happen in this reply: ${run.firstMove}`, `Fit it to where ${u} is right now. It comes to ${u} and waits for an answer: they can take it up, refuse it or walk away. It takes nothing from them, does not hurt or trap them, and settles nothing. Do not say what is behind it. Stop there, before ${u} reacts. If it would break into something ${u} is in the middle of, leave it out.`);
        } else if (hint) {
            sent = hint.id;
            lines.push(`If this scene allows it, let this pass by: ${hint.text}`, `One small detail that ${u} could see or hear right where they are, with no emphasis and no explanation. Nobody brings it to ${u} as news. If it belongs to another place or does not fit, leave it out. Do not offer it as a choice.`);
        }
        // Someone the story has no name for yet cannot be recognised, so then it always stays in.
        const people = Object.fromEntries(run.cast.filter(c => c.name).map((c, i) => [`p${i}`, callNames(c.name)]));
        const around = offered || move || run.sinceHint < HINT_FRESH_FOR
            || !run.cast.length || run.cast.some(c => !c.name || c.as || isNewHere(c))
            || namedIn(recentText, people).length > 0
            || Object.values(people).some(p => [p.name, ...p.aliases].some(n => whoIs(scene.present, n)));
        const questions = around ? openQuestions(run) : [];
        if (questions.length) lines.push(`Still unexplained: ${questions.join('; ')}.${offered || move ? '' : ` Do not bring it up or point to it: that is for ${u} to do.`} If ${u} asks, do not answer or explain it, and do not wave it away as nothing: whoever is pressed about it dodges, lies or does not know.`);
        const said = lines.join('\n');
        for (const c of run.cast) if (c.card && isNamedIn(`${said}\n${hint?.needs || ''}`, c.name)) lines.push(cardLine(c));
        for (const c of unnamed) if (c.name && namedIn(said, { c: { name: c.name } }).length) lines.push(`${c.name} is not someone new, but the one the story has called "${c.as}" so far.`);
    }
    return { text: asNote(lines), key: run.key, sent };
}

/** After the player turned a first move away: the plan is over, so its visitor must not come back by letter. */
export function buildAwayNote(config, state, { userName = '{{user}}' } = {}) {
    if (!isPlanningOn(config) || !state?.away || state.run || state.paused) return null;
    const u = userName || '{{user}}';
    return {
        text: asNote([
            `${u} turned this away: ${state.away.event}`,
            `It is over and leaves for good. Nobody comes back about it, and no letter, message, threat or other sign of it follows. Do not bring it up again. If ${u} does, answer them.`,
        ]),
        key: '',
        sent: '',
    };
}

/**
 * Takes the plan's hidden fact out of the records the narrator reads, so it cannot come out early.
 * Once the plan is open the note itself states the fact, so only a second copy of it is left out.
 */
export function withholdPlanFact(state, run) {
    const secret = clip(run?.phase === 'open' ? run.fact : run?.hold, SOURCE_LENGTH);
    if (!secret) return state;
    const same = (v) => clip(v, SOURCE_LENGTH) === secret;
    const mapValues = (obj, fn) => Object.fromEntries(Object.entries(obj || {}).map(([k, v]) => [k, v ? fn(v) : v]));
    const out = { ...state };
    if (state.notebook?.truths) out.notebook = { ...state.notebook, truths: state.notebook.truths.filter(t => !same(t.truth)) };
    if (state.npcs?.records) {
        out.npcs = {
            ...state.npcs,
            records: mapValues(state.npcs.records, r => ({
                ...r,
                ...(same(r.agenda) ? { agenda: '' } : {}),
                ...(same(r.hook) ? { hook: '' } : {}),
                ...(r.secrets?.some(same) ? { secrets: r.secrets.filter(s => !same(s)) } : {}),
                ...(r.life?.log?.some(e => same(e.text)) ? { life: { ...r.life, log: r.life.log.filter(e => !same(e.text)) } } : {}),
            })),
        };
    }
    if (state.world) {
        out.world = {
            ...state.world,
            cast: mapValues(state.world.cast, c => ({ ...c, ...(same(c.agenda) ? { agenda: '' } : {}), ...(same(c.secret) ? { secret: '' } : {}) })),
            seeds: (state.world.seeds || []).filter(s => !same(s)),
        };
    }
    return out;
}

// ── Checks ─────────────────────────────────────────────────────────────────

const Q = {
    route: 'In latestUserInput, does the player do one of the things listed in plan.waysIn, or ask about or look into the exact subject of one of plan.openQuestions? Answer no if they follow a different lead, even one about the same crime, person or place.',
    reaction: 'How does the player\'s latest message treat plan.lastDetail from the reply before it?',
    offer: 'How does the player\'s latest message treat plan.event, which the story has put in front of them?',
    // Two questions: waiting in a hiding place is as quiet a message as waiting by the fire.
    pause: 'Does latestUserInput end with the player waiting, resting, travelling, arriving somewhere, doing something idle or letting time pass? Answer no if it ends with them talking to someone or setting out to achieve something.',
    busy: 'Where does latestUserInput leave the player: still in danger, hiding, busy with a delicate task, facing someone who waits for an answer, or in an intimate moment? Answer yes if any of these is still true after it, and no if they walked away from it, went to bed or let time pass.',
    shown: 'Does the latest reply contain plan.detail, in any wording? Answer yes even if it is only mentioned in passing.',
    moved: 'Does plan.event itself take place in the latest reply, in any wording? Answer no if something else happens that only resembles it, or if it is only announced by a sound.',
    broken: 'Do the events of the story now rule out plan.situation, or has the story clearly given another answer than plan.hiddenFact? Answer no if it simply has not come up yet.',
    resolved: 'By the end of the latest reply, has the player character dealt with plan.situation: settled it, acted on it with a clear result, or turned it down? Answer no while it is still unfolding.',
};
const REACTIONS = {
    follows: 'It reacts to the detail: asks, looks closer or acts on it.',
    none: 'It does not react to the detail.',
    away: 'It noticed the detail and clearly does not want to deal with it.',
};
const OFFER_REACTIONS = {
    follows: 'It takes it up: answers, asks about it, looks into it or goes along with it.',
    none: 'It does not react to it.',
    away: 'It refuses it, sends it away or walks away from it.',
};
const lastShown = (run) => shownHints(run).at(-1);

/** Questions about the player's message, asked before the reply so the narrator is ready for it. */
export function planQuestionsBefore(run) {
    if (!run || run.phase === 'open' || !shownHints(run).length) return null;
    const offered = run.phase === 'offered';
    const fresh = !offered && run.react === 2;
    return {
        questions: {
            plan__route: { type: 'noul', instructions: Q.route },
            ...(fresh ? { plan__reaction: { type: 'choice', instructions: Q.reaction, criteria: REACTIONS } } : {}),
            ...(offered ? { plan__reaction: { type: 'choice', instructions: Q.offer, criteria: OFFER_REACTIONS } } : {}),
            ...(run.mayMove ? { plan__pause: { type: 'noul', instructions: Q.pause }, plan__busy: { type: 'noul', instructions: Q.busy } } : {}),
        },
        state: {
            waysIn: run.routes,
            openQuestions: openQuestions(run),
            ...(fresh ? { lastDetail: lastShown(run).text } : {}),
            ...(offered ? { event: run.firstMove } : {}),
        },
    };
}

/** Questions about the latest reply. A situation that has only just opened is not over yet. */
export function planQuestionsAfter(run) {
    if (!run) return null;
    if (run.phase === 'open') {
        return run.replies < 2 ? null : { questions: { plan__resolved: { type: 'noul', instructions: Q.resolved } }, state: { situation: run.purpose } };
    }
    const hint = run.hints.find(h => h.id === run.sent);
    const move = run.sent === MOVE;
    return {
        questions: {
            ...(hint || move ? { plan__shown: { type: 'noul', instructions: move ? Q.moved : Q.shown } } : {}),
            plan__broken: { type: 'noul', instructions: Q.broken },
        },
        state: { ...(hint ? { detail: hint.text } : {}), ...(move ? { event: run.firstMove } : {}), situation: run.purpose, hiddenFact: run.fact },
    };
}

const isYes = (a, threshold = YES) => (a?.type === 'noul' && !a.refused && Number.isFinite(a.noul) ? a.noul >= threshold : undefined);
const known = (obj) => {
    const out = Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== undefined));
    return Object.keys(out).length ? out : null;
};

/** What the answers say, or null when nothing was asked or nobody answered. */
export const readPlanAnswersBefore = (answers = {}) => known({
    route: isYes(answers.plan__route),
    reaction: answers.plan__reaction?.type === 'choice' && REACTIONS[answers.plan__reaction.choice] ? answers.plan__reaction.choice : undefined,
    lull: isYes(answers.plan__pause) === undefined ? undefined : isYes(answers.plan__pause) && isYes(answers.plan__busy, BUSY_YES) === false,
});
export const readPlanAnswersAfter = (answers = {}) => known({
    shown: isYes(answers.plan__shown, SHOWN_YES),
    broken: isYes(answers.plan__broken),
    resolved: isYes(answers.plan__resolved),
});

/**
 * The same checks for the Clerk, used while the Decisions model is off. It never gets the purpose or
 * an unopened fact: it might record them as something that happened.
 */
export function planClerkPart(config, state) {
    const run = config?.decisions?.enabled ? null : activeRun(config, state?.planning);
    if (!run || isPlanBlocked({ config, state, combatBoardActive: Boolean(config._combatBoardActive) })) return null;
    const asks = {};
    const note = {};
    if (run.phase === 'open') {
        if (run.replies < 2) return null;
        note.situation = run.purpose;
        asks.resolved = 'the player character has dealt with storyNote.situation: settled it, acted on it with a clear result, or turned it down.';
    } else {
        const hint = run.hints.find(h => h.id === run.sent);
        if (hint) {
            note.detail = hint.text;
            asks.shown = 'the latest reply contains storyNote.detail, in any wording.';
        } else if (run.sent === MOVE) {
            note.event = run.firstMove;
            asks.shown = 'storyNote.event itself takes place in the latest reply, in any wording. Something that only resembles it, or is only announced by a sound, is false.';
        }
        if (shownHints(run).length) {
            note.waysIn = run.routes;
            note.openQuestions = openQuestions(run);
            asks.route = 'the player\'s last message does one of the things in storyNote.waysIn, or asks about or looks into the exact subject of one of storyNote.openQuestions. Following a different lead, even one about the same crime, person or place, is false.';
            asks.answered = 'the latest reply settles one of storyNote.openQuestions for good, by showing what happened or by clear proof. Someone who dodges, lies, makes an excuse or gives their own explanation settles nothing: that is false.';
            if (run.phase === 'offered') {
                // On the reply that made the move, the player has not answered it yet.
                if (run.replies) {
                    note.event = run.firstMove;
                    asks.takenUp = 'the player\'s last message takes up storyNote.event: answers, asks about it, looks into it or goes along with it.';
                    asks.turnedAway = 'the player\'s last message refuses storyNote.event, sends it away or walks away from it.';
                }
            } else if (run.react === 1) {
                note.lastDetail = lastShown(run).text;
                asks.turnedAway = 'the player\'s last message noticed storyNote.lastDetail and clearly does not want to deal with it.';
            }
            if (run.mayMove) {
                asks.atRest = 'the player\'s last message ends with them waiting, resting, travelling, arriving somewhere, doing something idle or letting time pass. If it ends with them talking to someone or setting out to achieve something, that is false.';
                asks.busy = 'at the end of the latest reply someone is talking to the player character or waits for their answer, or the player character is in danger, hiding, in the middle of a task or in an intimate moment.';
            }
        }
    }
    if (!Object.keys(asks).length) return null;
    return {
        schemaText: `"storyNote": { ${Object.keys(asks).map(k => `"${k}": false`).join(', ')} }`,
        rules: [
            '- storyNote is a private note about what may come later. It has NOT happened: never record anything from it in another module. Always answer its fields with true or false:',
            ...Object.entries(asks).map(([k, text]) => `  - storyNote.${k}: true only if ${text}`),
        ],
        snapshot: note,
    };
}

/** The Clerk's answers in the form of the two checks above. */
export function readPlanClerkReport(report) {
    if (!report || typeof report !== 'object') return { judge: null, player: null };
    const flag = (v) => (typeof v === 'boolean' ? v : undefined);
    const turnedAway = flag(report.turnedAway);
    const route = flag(report.route);
    const follows = route || report.takenUp === true;
    return {
        // The reply to a direct question is a dodge or a lie, as the note asks for. That must not end the plan just as it opens.
        judge: known({ shown: flag(report.shown), broken: follows ? false : flag(report.answered), resolved: flag(report.resolved), lull: flag(report.atRest) === undefined ? undefined : report.atRest && report.busy === false }),
        player: known({ route, reaction: turnedAway ? 'away' : follows ? 'follows' : turnedAway === false ? 'none' : undefined }),
    };
}

// ── Spoilers ───────────────────────────────────────────────────────────────

/** Background prompts whose text would spoil the story. */
export function isPlanLog({ job = '', messages = [] } = {}) {
    return String(job).startsWith('plan_') || messages.some(m => /"plan__|"storyNote"/.test(String(m?.content || '')));
}
