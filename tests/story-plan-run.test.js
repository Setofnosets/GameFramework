import { describe, it, expect } from 'vitest';
import { createDefaultConfig } from '../src/core/config/blueprints.js';
import { buildPostTurnDecisionQuestions, buildPreTurnDecisionQuestions } from '../src/core/decisions/decisions.js';
import { composePromptZones } from '../src/core/prompt/composer.js';
import { buildClerkMessages } from '../src/modules/clerk-protocol.js';
import { notebookModule } from '../src/modules/notebook.js';
import { npcsModule } from '../src/modules/npcs.js';
import { worldModule } from '../src/modules/world.js';
import { planningModule } from '../src/modules/planning.js';
import {
    betterPlan,
    buildAwayNote,
    buildPlanNote,
    isNamedIn,
    isPlanBlocked,
    needsRewrite,
    nextPlan,
    planQuestionsAfter,
    planQuestionsBefore,
    readPlanAnswersAfter,
    readPlanAnswersBefore,
    readPlanClerkReport,
    shownHints,
    waitingPlans,
} from '../src/modules/plan-run.js';

const FACT = 'Tomas sells the crew\'s plans to a buyer.';
const PLAN = {
    id: 'p1',
    kind: 'relationship',
    size: 'medium',
    want: 'Tomas wants out of the city.',
    purpose: 'Alex learns who sells them out and must decide what to do.',
    fact: FACT,
    hold: '',
    cast: [{ name: 'Tomas', role: 'the fixer', status: 'known' }],
    hints: [
        { text: 'Tomas pays in new coins.', question: 'where the coins came from', needs: 'Tomas' },
        { text: 'A stranger asks for Tomas at the bar.', question: 'who the stranger is', needs: '' },
        { text: 'Tomas burns a letter.', question: 'what the letter said', needs: 'Tomas' },
    ],
    routes: ['Alex looks into the money.', 'Alex follows the stranger.'],
    firstMove: 'The buyer knocks.',
    mood: 'quiet, sad',
};
const SMALL = { ...PLAN, size: 'small', hints: PLAN.hints.slice(0, 1) };
const K = 'r1';

const run = (...deltas) => deltas.flat().reduce((s, d) => planningModule.apply(s, d).state, planningModule.empty());
const more = (state, ...deltas) => deltas.flat().reduce((s, d) => planningModule.apply(s, d).state, state);
const start = (plan = PLAN) => ({ start: { key: K, draft: 'd1', plan } });
const tick = (sent = '') => ({ tick: { key: K, sent } });
const ticks = (n, sent = '') => Array.from({ length: n }, () => tick(sent));
const judge = (v) => ({ judge: { key: K, ...v } });
const player = (v) => ({ player: { key: K, ...v } });
const show = (id) => [tick(id), judge({ shown: true })];
const HERE = { known: true, present: { c0: { name: 'Tomas' } } };
const AWAY = { known: true, present: { c0: { name: 'Mirel' } } };
const note = (state, opts = {}) => buildPlanNote(state.run, { scene: HERE, userName: 'Alex', ...opts });

describe('life of a plan', () => {
    it('places its hints one by one, with quiet replies in between, and is then ready', () => {
        let s = run(start());
        expect(note(s).sent).toBe('h1');
        s = more(s, show('h1'));
        expect(shownHints(s.run)).toHaveLength(1);
        expect([0, 1, 2, 3].map(n => note(more(s, ticks(n))).sent)).toEqual(['', '', '', 'h2']);
        s = more(s, ticks(3), show('h2'));
        expect(s.run).toMatchObject({ phase: 'ready', replies: 0 });
        expect(run(start(SMALL), show('h1')).run.phase).toBe('ready');
    });

    it('offers a hint the narrator left out again, and drops it after three tries', () => {
        const no = [tick('h1'), judge({ shown: false })];
        const s = run(start(), no);
        expect(note(s).sent).toBe('h1');
        const dropped = more(s, no, no);
        expect(dropped.run.hints[0].state).toBe('skipped');
        expect(note(dropped).sent).toBe('h2');
    });

    it('waits before repeating a hint nobody could check, so it is not told twice in a row', () => {
        const s = run(start(), tick('h1'));
        expect(note(s).sent).toBe('');
        expect(note(more(s, ticks(3))).sent).toBe('h1');
        const thrice = [tick('h1'), ...ticks(3)];
        expect(run(start(), thrice, thrice, thrice).run.hints[0].state).toBe('skipped');
    });

    it('opens when the player takes a way in, but only after a hint', () => {
        expect(run(start(), player({ route: true })).run.phase).toBe('hinting');
        const s = run(start(), show('h1'), player({ route: true, reaction: 'follows' }));
        expect(s.run).toMatchObject({ phase: 'open', replies: 0 });
        expect(more(s, tick(), judge({ resolved: true }))).toMatchObject({ run: null, rest: 5, closed: [{ reason: 'done', draft: 'd1', plan: 'p1' }] });
        expect(more(s, ticks(5)).run).not.toBe(null);
        expect(more(s, ticks(6)).closed[0].reason).toBe('done');
    });

    it('rests after an ignored hint and ends when the player turns it away twice', () => {
        const ignored = run(start(), show('h1'), player({ reaction: 'none' }));
        expect(ignored.run.quiet).toBe(5);
        const once = run(start(), show('h1'), player({ route: true, reaction: 'away' }));
        expect(once.run).toMatchObject({ phase: 'hinting', refusals: 1 });
        const twice = more(once, ticks(5), show('h2'), player({ reaction: 'away' }));
        expect(twice).toMatchObject({ run: null, closed: [{ reason: 'refused', hints: [PLAN.hints[0].text, PLAN.hints[1].text] }] });
    });

    it('ends quietly when the story rules it out or nothing comes of it', () => {
        expect(run(start(), tick(), judge({ broken: true })).closed[0].reason).toBe('broken');
        expect(run(start(SMALL), ticks(9)).run).not.toBe(null);
        expect(run(start(SMALL), ticks(10)).closed[0].reason).toBe('expired');
        expect(run(start(SMALL), show('h1'), ticks(20)).closed[0].reason).toBe('expired');
        expect(run(start(SMALL), ticks(9), show('h1')).run.phase).toBe('ready');
    });

    it('counts the rest between plans down and starts only one at a time', () => {
        const s = run(start(), { close: { key: K, reason: 'dropped' } });
        expect(more(s, ticks(2)).rest).toBe(3);
        expect(more(s, ticks(9)).rest).toBe(0);
        const other = { start: { key: 'r2', draft: 'd2', plan: SMALL } };
        expect(run(start(), other).run.key).toBe(K);
        expect(run(start(), { start: { ...other.start, replace: true } })).toMatchObject({ run: { key: 'r2' }, rest: 0, closed: [{ reason: 'replaced' }] });
    });

    it('ignores results meant for another plan', () => {
        const s = run(start(), show('h1'));
        const stale = more(s, { judge: { key: 'old', broken: true } }, { player: { key: 'old', route: true } }, { close: { key: 'old' } }, { rewrite: { key: 'old', fits: false } });
        expect(stale.run).toEqual(s.run);
        expect(run(start(), { tick: { key: 'old', sent: 'h1' } }).run.sent).toBe('');
    });

    it('rewrites only what is not on the page yet', () => {
        const s = run(start(), show('h1'), ticks(3), tick('h2'), judge({ shown: false }));
        const after = more(s, { rewrite: { key: K, hints: [{ text: 'New hint.' }], routes: ['a', 'b'], purpose: 'Something else', fact: 'Changed' } });
        expect(after.run).toMatchObject({ purpose: PLAN.purpose, fact: FACT, routes: ['a', 'b'], rewrites: 1 });
        expect(after.run.hints.map(h => [h.id, h.text, h.state])).toEqual([['h1', PLAN.hints[0].text, 'shown'], ['r1h1', 'New hint.', '']]);
        expect(more(s, { rewrite: { key: K, fits: false } }).closed[0].reason).toBe('broken');
    });

    it('asks for a rewrite when no hint suits the scene, none is left, or they are old', () => {
        expect(needsRewrite(run(start(), ticks(4)).run)).toBe(false);
        expect(needsRewrite(run(start(), ticks(5)).run)).toBe(true);
        const no = Array.from({ length: 3 }, () => [tick('h1'), judge({ shown: false })]).flat();
        expect(needsRewrite(run(start({ ...PLAN, hints: PLAN.hints.slice(0, 1) }), no).run)).toBe(true);
        expect(needsRewrite(run(start(), show('h1'), ticks(3), show('h2'), ticks(11)).run)).toBe(true);
        const rewrite = { rewrite: { key: K, hints: ['x'] } };
        expect(needsRewrite(run(start(), rewrite, rewrite, rewrite, ticks(9)).run)).toBe(false);
    });
});

describe('the first move', () => {
    const LULL = player({ route: false, lull: true });
    const waiting = (plan = SMALL) => run(start(plan), show('h1'), player({ reaction: 'none' }), ticks(6)); // ready, and nothing came of the hint
    const made = [LULL, tick('move'), judge({ shown: true })];

    it('comes only after the player had time to follow the hint, and only at a natural break', () => {
        for (const n of [0, 3, 5]) expect(run(start(SMALL), show('h1'), ticks(n), LULL).run.mayMove).toBe(false);
        const s = waiting();
        expect(s.run.mayMove).toBe(true);
        expect(note(s).sent).toBe('');
        expect(note(more(s, player({ lull: false }))).sent).toBe('');
        const { text, sent } = note(more(s, LULL));
        expect(sent).toBe('move');
        expect(text).toContain('Let this happen in this reply: The buyer knocks.');
        expect(text).toContain('refuse it or walk away');
        for (const hidden of [FACT, PLAN.purpose, PLAN.want]) expect(text).not.toContain(hidden);
        // One break is good for one reply.
        expect(more(s, LULL, tick()).run.lull).toBe('');
    });

    it('needs enough hints on the page, something to do, and a player who turned nothing away', () => {
        expect(run(start(), show('h1'), ticks(12), LULL).run).toMatchObject({ phase: 'hinting', mayMove: false });
        expect(run(start({ ...SMALL, firstMove: '' }), show('h1'), ticks(12)).run.mayMove).toBe(false);
        expect(run(start(SMALL), show('h1'), player({ reaction: 'away' }), ticks(12)).run.mayMove).toBe(false);
        // An extra hint gives the player new time to answer.
        const extra = run(start(), show('h1'), ticks(3), show('h2'), ticks(6), show('h3'));
        expect(extra.run).toMatchObject({ phase: 'ready', mayMove: false });
        expect(more(extra, ticks(6)).run.mayMove).toBe(true);
    });

    it('goes before an extra hint, but not in the same reply', () => {
        const s = run(start(), show('h1'), ticks(3), show('h2'), ticks(6));
        expect(note(s).sent).toBe('h3');
        expect(note(more(s, LULL))).toMatchObject({ sent: 'move', text: expect.not.stringContaining(PLAN.hints[2].text) });
    });

    it('leaves the answer to the player, and opens when they take it up', () => {
        const s = more(waiting(), made);
        expect(s.run).toMatchObject({ phase: 'offered', moved: true, replies: 0, mayMove: false });
        const { text, sent } = note(s, { scene: AWAY });
        expect(sent).toBe('');
        expect(text).toContain('take up, refuse or ignore');
        expect(text).toContain('Still unexplained: where the coins came from. If Alex asks');
        expect(text).not.toContain(FACT);
        for (const yes of [{ reaction: 'follows' }, { route: true, reaction: 'none' }]) expect(more(s, player(yes)).run.phase).toBe('open');
        expect(note(more(s, player({ reaction: 'follows' }))).text).toContain(FACT);
    });

    it('ends for good when the player turns it away, and fades when they ignore it', () => {
        const s = more(waiting(), made);
        const refused = more(s, player({ route: true, reaction: 'away' }));
        expect(refused).toMatchObject({ run: null, rest: 5, closed: [{ reason: 'refused', hints: [PLAN.hints[0].text, PLAN.firstMove] }] });
        const ignored = more(s, player({ reaction: 'none' }), ticks(5));
        expect(ignored.run.phase).toBe('offered');
        expect(note(ignored).sent).toBe('');
        expect(more(ignored, tick()).closed[0].reason).toBe('expired');
    });

    it('keeps what was turned away out of the next few replies', () => {
        const config = { modules: { planning: true } };
        const away = (s) => buildAwayNote(config, s, { userName: 'Alex' });
        const refused = more(waiting(), made, player({ reaction: 'away' }));
        expect(away(refused)).toMatchObject({ key: '', sent: '', text: expect.stringContaining('Alex turned this away: The buyer knocks.') });
        expect(away(refused).text).not.toContain(FACT);
        expect(away(more(refused, ticks(2)))).toBeTruthy();
        expect(away(more(refused, ticks(3)))).toBe(null);
        expect(away({ ...refused, paused: true })).toBe(null);
        expect(buildAwayNote({ modules: {} }, refused)).toBe(null);
        // Turning a hint away twice ends the plan too, but nobody came who could come back.
        expect(run(start(SMALL), show('h1'), player({ reaction: 'away' }), player({ reaction: 'away' })).away).toBe(null);
    });

    it('tries twice when the narrator leaves it out, and never again when nobody could tell', () => {
        const left = [LULL, tick('move'), judge({ shown: false })];
        const once = more(waiting(), left);
        expect(once.run).toMatchObject({ phase: 'ready', mayMove: false });
        const again = more(once, ticks(3));
        expect(again.run.mayMove).toBe(true);
        expect(more(again, left, ticks(5)).run.mayMove).toBe(false);
        expect(more(waiting(), LULL, tick('move'), ticks(8)).run.mayMove).toBe(false);
    });

    it('waits long before the next one, also in another plan', () => {
        const refused = more(waiting(), made, player({ reaction: 'away' }));
        expect(refused.moveRest).toBe(20);
        const next = more(refused, ticks(5), { start: { key: K, draft: 'd2', plan: SMALL } }, show('h1'), ticks(13));
        expect(next).toMatchObject({ moveRest: 1, run: { mayMove: false } });
        expect(more(next, tick()).run.mayMove).toBe(true);
        // Chats from before first moves have no count yet.
        const old = waiting();
        delete old.moveRest;
        expect(more(old, tick())).toMatchObject({ moveRest: 0, run: { mayMove: true } });
    });

    it('keeps the plan as it is once the move is made', () => {
        const s = more(waiting(), made);
        expect(more(s, { rewrite: { key: K, hints: ['x'], firstMove: 'Something else.' } }).run).toMatchObject({ firstMove: PLAN.firstMove, rewrites: 0 });
        expect(needsRewrite({ ...s.run, age: 99 })).toBe(false);
    });

    it('asks for a break only when a move is due, and how the player took it only once it is made', () => {
        const keys = (q) => Object.keys(q.questions);
        expect(keys(planQuestionsBefore(run(start(SMALL), show('h1'), ticks(5)).run))).toEqual(['plan__route']);
        expect(keys(planQuestionsBefore(waiting().run))).toEqual(['plan__route', 'plan__pause', 'plan__busy']);
        const after = planQuestionsAfter(more(waiting(), LULL, tick('move')).run);
        expect(after.state.event).toBe(PLAN.firstMove);
        expect(keys(after)).toEqual(['plan__shown', 'plan__broken']);
        const offered = planQuestionsBefore(more(waiting(), made, ticks(2)).run);
        expect(keys(offered)).toEqual(['plan__route', 'plan__reaction']);
        expect(offered.state.event).toBe(PLAN.firstMove);
        const breakAt = (pause, busy) => readPlanAnswersBefore({ plan__pause: { type: 'noul', noul: pause }, ...(busy === undefined ? {} : { plan__busy: { type: 'noul', noul: busy } }) });
        expect(breakAt(0.9, 0.1)).toEqual({ lull: true });
        expect(breakAt(0.1, 0.1)).toEqual({ lull: false });
        // Waiting quietly behind the crates while guards search the pier.
        expect(breakAt(0.95, 0.85)).toEqual({ lull: false });
        expect(breakAt(0.95)).toEqual({ lull: false });
    });

    it('works with the Clerk alone', () => {
        const prompt = (planning) => buildClerkMessages({ config: { ...createDefaultConfig('narrative_adventure'), modules: { planning: true }, decisions: { enabled: false } }, state: { planning }, latestAssistantText: 'x' }).map(m => m.content).join('\n');
        expect(prompt(run(start(SMALL), show('h1'), ticks(5)))).not.toContain('storyNote.atRest');
        expect(prompt(waiting())).toMatch(/storyNote\.atRest[^]*storyNote\.busy/);
        const s = more(waiting(), judge({ lull: true }));
        expect(note(s).sent).toBe('move');
        // Nobody has judged what the player does next, but speech is easy to see.
        for (const userText of ['"Sit with me," I say.', '\u201CSit.\u201D', '\u2014Hola, \u00BFqui\u00E9n eres?']) expect(note(s, { userText }).sent).toBe('');
        expect(note(s, { userText: 'I go up to my well-kept room.' }).sent).toBe('move');
        const judged = note(more(waiting(), LULL), { userText: '"Good night," I say, and go up to bed.' });
        expect(judged.sent).toBe('move');
        const sent = prompt(more(s, tick('move')));
        expect(sent).toContain('storyNote.shown');
        expect(sent).toContain(PLAN.firstMove);
        // The Clerk may run twice on the reply that made the move. The player has not answered yet.
        expect(prompt(more(s, tick('move'), judge({ shown: true })))).not.toContain('storyNote.turnedAway');
        const asked = prompt(more(s, tick('move'), judge({ shown: true }), tick()));
        for (const key of ['takenUp', 'turnedAway']) expect(asked).toContain(`storyNote.${key}`);
        for (const hidden of [FACT, PLAN.purpose, PLAN.want]) expect(asked).not.toContain(hidden);
        expect(readPlanClerkReport({ route: false, takenUp: true, turnedAway: false, answered: true })).toEqual({ judge: { broken: false }, player: { route: false, reaction: 'follows' } });
        expect(readPlanClerkReport({ atRest: true, busy: false })).toEqual({ judge: { lull: true }, player: null });
        for (const no of [{ atRest: true, busy: true }, { atRest: false, busy: false }, { atRest: true }]) expect(readPlanClerkReport(no).judge).toEqual({ lull: false });
    });
});

describe('plans in line', () => {
    const person = (name, status = 'known') => ({ name, role: 'someone', status });
    const P = (id, over = {}) => ({ ...PLAN, id, rejected: '', ...over });
    const draft = (id, at, plans, pick = 'p1') => ({ draft: { id, at, pick, plans } });
    const rate = (d, plan, rating) => ({ rate: { draft: d, plan, rating } });
    const begin = (d, plan, over = {}) => ({ start: { key: K, draft: d, plan, ...over } });
    const line = (s, opts = {}) => waitingPlans(s, { messageCount: 12, ...opts });
    const ids = (waiting) => waiting.map(w => `${w.draft}/${w.plan.id}`);
    const next = (s, now = {}) => { const w = nextPlan(s, line(s, now), { messageCount: 12, ...now }); return w && `${w.draft}/${w.plan.id}`; };
    const THREE = [P('p1'), P('p2', { kind: 'threat' }), P('p3', { rejected: 'Incomplete', rating: 'yes' })];

    it('keeps the good plans of a draft, not only the pick', () => {
        const s = run(draft('d1', 10, THREE));
        expect(ids(line(s))).toEqual(['d1/p1', 'd1/p2']);
        expect(next(s)).toBe('d1/p1');
        expect(ids(line(run(draft('d1', 10, THREE), begin('d1', THREE[0]))))).toEqual(['d1/p2']);
    });

    it('leaves out what the player ruled out, what was used, what is gone and what is too old', () => {
        const s = run(draft('d1', 10, THREE));
        expect(ids(line(more(s, rate('d1', 'p1', 'no'))))).toEqual(['d1/p2']);
        expect(ids(line(more(s, { avoid: 'relationship' })))).toEqual(['d1/p2']);
        expect(ids(line(more(s, { gone: { draft: 'd1', plan: 'p1' } })))).toEqual(['d1/p2']);
        expect(ids(line(more(s, { gone: { draft: 'nope', plan: 'p1' } })))).toEqual(['d1/p1', 'd1/p2']);
        expect(ids(line(s, { holds: p => p.kind === 'threat' }))).toEqual(['d1/p2']);
        expect(line(s, { messageCount: 130 })).toHaveLength(2);
        expect(line(s, { messageCount: 131 })).toHaveLength(0);
        // Even after the short memory of ended plans has forgotten it.
        const used = more(s, begin('d1', THREE[0]), { close: { key: K, reason: 'dropped' } });
        used.closed = [];
        expect(ids(line(used))).toEqual(['d1/p2']);
    });

    it('holds three at most: favourites first, then the newest', () => {
        const s = run(draft('old', 2, [P('p1'), P('p2')]), draft('new', 10, [P('p1'), P('p2'), P('p3')], 'p2'));
        expect(ids(line(s))).toEqual(['new/p2', 'new/p1', 'new/p3']);
        expect(ids(line(more(s, rate('old', 'p2', 'yes'))))).toEqual(['old/p2', 'new/p2', 'new/p1']);
    });

    it('chooses by favourite, then open hint, then fresh pick, then who is around, then variety', () => {
        const tomas = { cast: [person('Tomas')] };
        const mirel = { cast: [person('Mirel')] };
        const open = { source: { type: 'unexplained detail', quote: 'a coin' } };
        const plans = [P('p1', tomas), P('p2', { ...mirel, ...open }), P('p3', mirel)];
        const s = run(draft('d1', 10, plans));
        expect(next(more(s, rate('d1', 'p3', 'yes')))).toBe('d1/p3');
        expect(next(s)).toBe('d1/p2');
        const plain = run(draft('d1', 10, [P('p1', tomas), P('p2', mirel)]));
        expect(next(plain, { scene: AWAY })).toBe('d1/p1');
        // Once the pick is no longer fresh, the people of the scene decide.
        expect(next(plain, { scene: AWAY, messageCount: 40 })).toBe('d1/p2');
        expect(next(plain, { recentText: 'Mirel laughs.', messageCount: 40 })).toBe('d1/p2');
        expect(next(plain, { messageCount: 40 })).toBe('d1/p1');
        const kinds = more(run(draft('d1', 10, [P('p1'), P('p2'), P('p3', { kind: 'threat' })], 'p2')), begin('d1', PLAN), { close: { key: K, reason: 'done' } });
        expect(next(kinds, { messageCount: 40 })).toBe('d1/p3');
        expect(next(run())).toBe(null);
    });

    it('recognizes people the story only describes, and does not hold new people against a plan', () => {
        const stable = P('p2', { cast: [{ name: 'Rilla', as: 'the stablehand', role: 'x', status: 'unnamed' }] });
        const s = run(draft('d1', 10, [P('p1'), stable]));
        expect(next(s, { recentText: 'The stablehand waves.', messageCount: 40 })).toBe('d1/p2');
        const fresh = run(draft('d1', 10, [P('p1', { cast: [person('Tomas')] }), P('p2', { cast: [person('Corvin Hale', 'library')] })]));
        expect(next(fresh, { scene: AWAY, messageCount: 40 })).toBe('d1/p2');
    });

    describe('trading places', () => {
        const plans = [P('p1'), P('p2', { cast: [person('Mirel')] })];
        const now = { scene: AWAY, messageCount: 20 };
        const better = (s, at = now) => { const w = betterPlan(s, line(s, at), at); return w && w.plan.id; };
        const stuck = run(draft('d1', 10, plans), begin('d1', plans[0]), ticks(5));

        it('lets a plan that suits the scene go first while the running one is stuck', () => {
            expect(better(stuck)).toBe('p2');
            expect(better(stuck, { ...now, scene: HERE })).toBe(null);
            expect(better(stuck, { ...now, recentText: 'Tomas is late.' })).toBe(null);
            expect(better(stuck, { ...now, scene: { known: true, present: {} } })).toBe(null);
            expect(better(run(draft('d1', 10, plans), begin('d1', plans[0]), ticks(4)))).toBe(null);
        });

        it('never does so once a hint is out or was just given, or when the player chose the plan', () => {
            expect(better(run(draft('d1', 10, plans), begin('d1', plans[0]), show('h1'), ticks(9)))).toBe(null);
            expect(better(more(stuck, tick('h1')))).toBe(null);
            const chosen = run(draft('d1', 10, plans), begin('d1', plans[0], { replace: true }), ticks(5));
            expect(better(chosen)).toBe(null);
            expect(more(chosen, { start: { key: 'r2', draft: 'd1', plan: plans[1], swap: true } }).run.plan).toBe('p1');
        });

        it('puts the first one back in line, where it cannot take over the same way', () => {
            const s = more(stuck, { start: { key: 'r2', draft: 'd1', plan: plans[1], swap: true } });
            expect(s).toMatchObject({ run: { key: 'r2', plan: 'p2' }, closed: [], stepped: ['d1/p1'] });
            expect(ids(line(s))).toEqual(['d1/p1']);
            const later = more(s, ...Array.from({ length: 5 }, () => ({ tick: { key: 'r2', sent: '' } })));
            expect(better(later, { ...now, scene: HERE })).toBe(null);
            expect(next(more(later, { close: { key: 'r2', reason: 'dropped' } }))).toBe('d1/p1');
        });
    });

    it('asks for new hints at once when a plan starts late', () => {
        expect(needsRewrite(run(start()).run)).toBe(false);
        expect(needsRewrite(run({ start: { ...start().start, stale: true } }).run)).toBe(true);
    });
});

describe('what the narrator gets', () => {
    it('gives one hint and nothing about the plan behind it', () => {
        const { text } = note(run(start()));
        expect(text).toContain('Tomas pays in new coins.');
        for (const hidden of [FACT, PLAN.purpose, PLAN.want, PLAN.hints[1].text, PLAN.routes[0], PLAN.firstMove]) expect(text).not.toContain(hidden);
    });

    it('waits for the person a hint needs, and moves to one that suits the scene', () => {
        expect(note(run(start()), { scene: AWAY }).sent).toBe('h2');
        expect(note(run(start(SMALL)), { scene: AWAY })).toEqual({ text: '', key: K, sent: '' });
        // Without World State nobody knows who is there, so the narrator judges.
        expect(note(run(start()), { scene: { known: false, present: {} } }).sent).toBe('h1');
    });

    it('keeps a shown hint unexplained while its people are around or talked about', () => {
        const s = run(start(), show('h1'), player({ reaction: 'none' }), ticks(5));
        expect(note(s).text).toContain('Still unexplained: where the coins came from.');
        s.run.quiet = 1;
        expect(note(s, { scene: AWAY }).text).toBe('');
        // Right after the hint the player may ask about it without naming anyone.
        expect(note(run(start(), show('h1'), tick()), { scene: AWAY }).text).toContain('where the coins came from');
        expect(note(s, { scene: AWAY, recentText: 'I ask Mirel about Tomas.' }).text).toContain('where the coins came from');
        for (const cast of [[], [{ name: 'Corvin Hale', role: 'a buyer', status: 'new' }], [{ name: '', role: 'a buyer', status: 'new' }], [{ name: 'Rilla', role: 'a buyer', status: 'unnamed', as: 'the stablehand' }]]) {
            const plain = run(start({ ...SMALL, cast, hints: ['A door stands open.'] }), show('h1'), ticks(8));
            expect(note(plain, { scene: AWAY }).text).toContain('A door stands open.');
        }
    });

    it('introduces a character from the Library by what anyone can see', () => {
        const card = { role: 'wine trader', appearance: 'Tall, grey coat.', personality: 'polite', voice: '', agenda: 'Buy the plans', secrets: ['Works for the mayor'] };
        const cast = [{ name: 'Corvin Hale', role: 'the buyer', status: 'library', card }];
        const s = run(start({ ...SMALL, cast, hints: [{ text: 'Corvin Hale sits by the door.', question: 'who he waits for', needs: 'Corvin Hale' }] }));
        const { text } = note(s, { scene: AWAY });
        expect(text).toContain('About Corvin Hale: wine trader. Looks: Tall, grey coat. Manner: polite.');
        for (const hidden of ['Buy the plans', 'Works for the mayor', 'the buyer']) expect(text).not.toContain(hidden);
        const other = run(start({ ...SMALL, cast, hints: [{ text: 'A door stands open.', question: 'who left', needs: '' }] }));
        expect(note(other, { scene: AWAY }).text).not.toContain('Corvin');
        const open = note(more(s, show('h1'), player({ route: true })), { scene: AWAY });
        expect(open.text).toContain('Corvin Hale (the buyer)');
        expect(open.text).toContain('Looks: Tall, grey coat.');
    });

    it('shortens a long description to whole sentences', () => {
        const about = (appearance) => {
            const cast = [{ name: 'Corvin Hale', role: 'x', status: 'library', card: { appearance } }];
            return note(run(start({ ...SMALL, cast, hints: [{ text: 'Corvin Hale waits.', question: 'q', needs: '' }] }))).text.match(/Looks: (.*)/)[1];
        };
        expect(about(`Tall. Grey coat. ${'Long '.repeat(80)}scarf.`)).toBe('Tall. Grey coat.');
        expect(about('word '.repeat(100))).toMatch(/word word\.$/);
        expect(about('Tall.\n Grey coat. ')).toBe('Tall. Grey coat.');
    });

    it('knows people with a title by the name they go by', () => {
        const card = { role: 'duellist', appearance: 'Red velvet.' };
        const cast = [{ name: 'Dame Oriel Vance', role: 'in love', status: 'library', card }];
        const of = (text, needs) => note(run(start({ ...SMALL, cast, hints: [{ text, question: 'q', needs }] })), { scene: AWAY }).text;
        expect(of('Oriel loses at cards.', 'Oriel')).toContain('About Dame Oriel Vance: duellist.');
        // Shown without a name, the narrator still has to know what they look like.
        expect(of('A loud woman loses at cards.', 'Dame Oriel Vance')).toContain('Looks: Red velvet.');
        expect(isNamedIn('The door shuts.', 'Anna the Brave')).toBe(false);
    });

    it('ties a name the plan made up to the person the story already shows', () => {
        const cast = [{ name: 'Rilla', role: 'who took the coin', status: 'unnamed', as: 'the stablehand' }];
        const hints = [{ text: 'Rilla counts her coins twice.', question: 'who Rilla is paying', needs: 'Rilla' }];
        const s = run(start({ ...SMALL, cast, hints }));
        const who = 'Rilla is not someone new, but the one the story has called "the stablehand" so far.';
        const hint = note(s, { scene: { known: true, present: { c0: { name: 'Stablehand' } } } });
        expect(hint).toMatchObject({ sent: 'h1' });
        expect(hint.text).toContain(who);
        expect(hint.text).not.toContain('took the coin');
        expect(note(s, { scene: AWAY }).sent).toBe('');
        expect(note(run(start({ ...SMALL, cast, hints: ['A door stands open.'] }))).text).not.toContain('Rilla');
        expect(note(run(start({ ...SMALL, cast, hints }), show('h1'), player({ route: true }))).text).toContain('Rilla (called "the stablehand" so far; who took the coin)');
    });

    it('tells the fact once the plan is open, and leaves the outcome to the player', () => {
        const { text, sent } = note(run(start(), show('h1'), player({ route: true })));
        expect(text).toContain(FACT);
        expect(text).toContain('Tomas (the fixer)');
        expect(text).toContain('up to Alex');
        expect(sent).toBe('');
    });
});

describe('in the prompt', () => {
    const MODULES = { world: worldModule, notebook: notebookModule, npcs: npcsModule };
    const config = (over = {}) => {
        const c = createDefaultConfig('narrative_adventure');
        Object.assign(c.modules, { planning: true, world: true, notebook: true, npcs: true, lorebookAgent: false, ...over });
        c.tokenBudget = 6000;
        return c;
    };
    const SECRET = 'Tomas sells us out.';
    const stateWith = (planning) => ({
        planning,
        world: { ...worldModule.empty(), location: 'Bar', cast: { tomas: { name: 'Tomas', presence: 'present', agenda: SECRET, secret: SECRET } }, seeds: [SECRET, 'A brass key'] },
        notebook: { ...notebookModule.empty(), truths: [{ id: 'T1', truth: SECRET, hiddenFrom: ['PC'], clues: [], revealed: false }, { id: 'T2', truth: 'The mayor lies.', hiddenFrom: ['PC'], clues: [], revealed: false }] },
        npcs: { ...npcsModule.empty(), records: {
            tomas: { name: 'Tomas', role: 'fixer', agenda: SECRET, secrets: [SECRET, 'Fears dogs'], aliases: [], injection: 'auto', life: { enabled: true, log: [{ seq: 5, text: SECRET }], metSeq: 0 } },
            old: { name: 'Nils', role: 'smith', agenda: SECRET, aliases: [], injection: 'auto' },
        } },
    });
    const compose = (planning, opts = {}, over = {}) => composePromptZones({ config: config(over), state: stateWith(planning), modules: MODULES, recentText: 'Tomas nods.', userName: 'Alex', ...opts });
    const held = { ...PLAN, hold: SECRET };

    it('holds back exactly the record the plan is built on, everywhere it is written', () => {
        expect(compose(run()).dynamicText.split(SECRET).length).toBeGreaterThan(4);
        for (const over of [{}, { notebook: false }]) {
            const { dynamicText } = compose(run(start(held)), {}, over);
            expect(dynamicText).not.toContain(SECRET);
            expect(dynamicText).toContain('Fears dogs');
        }
        expect(compose(run(start(held))).dynamicText).toContain('The mayor lies.');
    });

    it('gives it back when the plan opens, is paused or ends', () => {
        for (const s of [run(start(held), show('h1'), player({ route: true })), run(start(held), { pause: true }), run(start(held), { close: { key: K } })]) {
            expect(compose(s).dynamicText).toContain(SECRET);
        }
    });

    it('places the note before the NPCs and reports it apart from the budget', () => {
        const { dynamicText, planNote, xray } = compose(run(start()));
        expect(planNote).toMatchObject({ key: K, sent: 'h1' });
        expect(dynamicText.indexOf('<Story_Note>')).toBeGreaterThan(dynamicText.indexOf('</Current_Info>'));
        expect(dynamicText.indexOf('<Story_Note>')).toBeLessThan(dynamicText.indexOf('<Relevant_NPCs>'));
        expect(dynamicText).toContain(xray.spoiler);
        expect(xray.breakdown.map(b => b.id)).toContain('story_plan');
    });

    it('says nothing during a fight, its aftermath, a defeat, or a prompt that is not for a reply', () => {
        const s = run(start(held));
        const quiet = [{ combatBoardActive: true }, { pendingCombatOutcome: { narratorSummary: 'You won.', outcome: 'victory' } }, { planAllowed: false }];
        for (const opts of quiet) {
            expect(compose(s, opts)).toMatchObject({ planNote: null, xray: { spoiler: '' } });
            expect(compose(s, opts).dynamicText).not.toContain(SECRET);
        }
        expect(isPlanBlocked({ config: config({ defeat: true }), state: { defeat: { active: true } } })).toBe(true);
        expect(isPlanBlocked({ config: config({ defeat: false }), state: { defeat: { active: true } } })).toBe(false);
        expect(compose(s, {}, { planning: false }).planNote).toBe(null);
    });
});

describe('checks', () => {
    const cfg = createDefaultConfig('narrative_adventure');
    cfg.modules.planning = true;
    const noul = (n) => ({ type: 'noul', noul: n });

    it('asks about the player only once a hint is shown, and about the reaction only once', () => {
        expect(planQuestionsBefore(run(start()).run)).toBe(null);
        const s = run(start(), show('h1'));
        expect(Object.keys(planQuestionsBefore(s.run).questions)).toEqual(['plan__route', 'plan__reaction']);
        expect(planQuestionsBefore(s.run).state.lastDetail).toBe(PLAN.hints[0].text);
        expect(Object.keys(planQuestionsBefore(more(s, player({ reaction: 'none' })).run).questions)).toEqual(['plan__route']);
        expect(JSON.stringify(planQuestionsBefore(s.run))).not.toContain(FACT);
    });

    it('asks after a reply only what the plan needs right now', () => {
        const keys = (s) => Object.keys(planQuestionsAfter(s.run)?.questions || {});
        expect(keys(run(start(), tick('h1')))).toEqual(['plan__shown', 'plan__broken']);
        expect(keys(run(start(), tick()))).toEqual(['plan__broken']);
        const open = run(start(), show('h1'), player({ route: true }));
        expect(keys(more(open, tick()))).toEqual([]);
        expect(keys(more(open, ticks(2)))).toEqual(['plan__resolved']);
    });

    it('joins the questions other parts ask, with the whole reply when a hint may be in it', () => {
        const state = { planning: run(start(), tick('h1')) };
        const latestAssistantText = `${'a'.repeat(5000)} new coins`;
        const after = buildPostTurnDecisionQuestions({ config: cfg, state, latestAssistantText, askPlan: true });
        expect(after.questions.plan__shown).toBeTruthy();
        expect(after.state.latestReply).toContain('new coins');
        const without = buildPostTurnDecisionQuestions({ config: cfg, state, latestAssistantText });
        expect(without.questions.plan__shown).toBeUndefined();
        expect(without.state.latestReply).toHaveLength(3000);
        const before = buildPreTurnDecisionQuestions({ config: cfg, state: { planning: run(start(), show('h1')) }, userText: 'Hm.', askPlan: true });
        expect(before.state.plan.waysIn).toEqual(PLAN.routes);
    });

    it('reads clear answers and leaves out the ones it did not get', () => {
        expect(readPlanAnswersBefore({ plan__route: noul(0.8), plan__reaction: { type: 'choice', choice: 'follows' } })).toEqual({ route: true, reaction: 'follows' });
        expect(readPlanAnswersBefore({ plan__route: { type: 'refusal', refused: true }, plan__reaction: { type: 'choice', choice: 'what' } })).toBe(null);
        expect(readPlanAnswersAfter({ plan__shown: noul(0.2), plan__broken: noul(0.3) })).toEqual({ shown: false, broken: false });
        // A subtle hint scores around a half, and must not be told twice.
        expect(readPlanAnswersAfter({ plan__shown: noul(0.5), plan__broken: noul(0.5) })).toEqual({ shown: true, broken: false });
        expect(readPlanAnswersAfter({})).toBe(null);
    });

    it('lets the Clerk answer while the Decisions model is off, without telling it the secret', () => {
        const prompt = (planning, over = {}) => buildClerkMessages({ config: { ...cfg, decisions: { enabled: false }, ...over }, state: { planning }, latestAssistantText: 'x' }).map(m => m.content).join('\n');
        const text = prompt(run(start(), tick('h1')));
        expect(text).toContain('"storyNote": { "shown": false }');
        const asked = prompt(run(start(), show('h1'), tick()));
        for (const key of ['route', 'answered', 'turnedAway']) expect(asked).toContain(`storyNote.${key}`);
        for (const t of [text, asked]) for (const hidden of [FACT, PLAN.purpose, PLAN.want]) expect(t).not.toContain(hidden);
        expect(prompt(run(start()))).not.toContain('storyNote');
        expect(prompt(run(start(), tick('h1')), { decisions: { enabled: true } })).not.toContain('storyNote');
        expect(prompt(run(start(), tick('h1')), { _combatBoardActive: true })).not.toContain('storyNote');
    });

    it('turns the Clerk report into the same results', () => {
        expect(readPlanClerkReport({ shown: true })).toEqual({ judge: { shown: true }, player: null });
        expect(readPlanClerkReport({ route: true, turnedAway: false, answered: false })).toEqual({ judge: { broken: false }, player: { route: true, reaction: 'follows' } });
        // Asked straight out, a character dodges. The Clerk may take that for the answer.
        expect(readPlanClerkReport({ route: true, answered: true }).judge).toEqual({ broken: false });
        expect(readPlanClerkReport({ route: false, answered: true }).judge).toEqual({ broken: true });
        expect(readPlanClerkReport({ turnedAway: true })).toEqual({ judge: null, player: { reaction: 'away' } });
        expect(readPlanClerkReport({ shown: 'maybe' })).toEqual({ judge: null, player: null });
        expect(readPlanClerkReport(null)).toEqual({ judge: null, player: null });
    });
});
