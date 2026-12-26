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
    buildPlanNote,
    isPlanBlocked,
    needsRewrite,
    planQuestionsAfter,
    planQuestionsBefore,
    readPlanAnswersAfter,
    readPlanAnswersBefore,
    readPlanClerkReport,
    shownHints,
    waitingPlan,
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

describe('which draft goes next', () => {
    const draft = (over = {}, plans = [{ ...PLAN, rejected: '' }, { ...PLAN, id: 'p2', kind: 'threat', rejected: '' }, { ...PLAN, id: 'p3', rejected: 'Incomplete', rating: 'yes' }]) => ({ draft: { id: 'd1', at: 10, pick: 'p1', plans, ...over } });
    const rate = (plan, rating) => ({ rate: { draft: 'd1', plan, rating } });
    const next = (s, count = 12) => waitingPlan(s, count)?.plan.id || null;

    it('takes the pick, unless the player rated otherwise', () => {
        expect(next(run(draft()))).toBe('p1');
        expect(next(run(draft(), rate('p1', 'no')))).toBe(null);
        expect(next(run(draft(), rate('p2', 'yes')))).toBe('p2');
        expect(next(run(draft({ pick: '' })))).toBe(null);
    });

    it('skips a draft that is old, already used, or of a kind left out in this chat', () => {
        expect(next(run(draft()), 40)).toBe(null);
        expect(next(run(draft(), start(), { close: { key: K, reason: 'dropped' } }))).toBe(null);
        const s = run(draft(), { avoid: 'relationship' });
        expect(next(s)).toBe(null);
        expect(next(more(s, { allowAll: true }))).toBe('p1');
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
