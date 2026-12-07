import { describe, it, expect } from 'vitest';
import {
    LEWD_TECHNIQUES,
    createLewdEncounter,
    listLegalLewdActions,
    executeLewdAction,
    chooseLewdAiAction,
    advanceLewdRound,
    submitLewdEncounter,
    surrenderLewdEncounter,
    addLewdParticipant,
    canTriggerLewdTool,
    triggerSafeWord,
} from '../src/core/combat/lewd-combat.js';
import { narrateLewdBeat, compileLewdTechniqueWithAi } from '../src/host/lewd-prose.js';

describe('Batch C — Full Opt-In Lewd Combat Parity', () => {
    it('initializes [LEWD] profiles with empty anatomy by default (never inferred from gender)', () => {
        const board = createLewdEncounter({
            participants: [
                { id: 'pc', name: 'Alex', gender: 'male' },
                { id: 'p1', name: 'Sera', gender: 'female', profile: { sensitivities: ['oral'], kinks: ['tease'] } },
            ],
        });

        expect(board.participants[0].profile.anatomy).toEqual([]);
        expect(board.participants[1].profile.anatomy).toEqual([]);
        expect(board.participants[1].profile.sensitivities).toEqual(['oral']);
        expect(board.participants[1].profile.kinks).toEqual(['tease']);
    });

    it('enforces anatomy gating and hard consent limits unconditionally', () => {
        const board = createLewdEncounter({
            participants: [
                { id: 'pc', name: 'Alex', hardLimits: ['bondage'], profile: { anatomy: [] } },
                { id: 'p1', name: 'Sera', hardLimits: [] },
            ],
        });

        // Without anatomy, penetrate is not legal
        const legalBefore = listLegalLewdActions(board, 'pc', 'p1');
        expect(legalBefore.some(t => t.id === 'penetrate')).toBe(false);
        expect(legalBefore.some(t => t.id === 'bind')).toBe(false);

        const blockedAnatomy = executeLewdAction(board, { actorId: 'pc', targetId: 'p1', techniqueId: 'penetrate' });
        expect(blockedAnatomy.ok).toBe(false);

        // With explicit anatomy, penetrate becomes legal
        const withAnatomy = createLewdEncounter({
            participants: [
                { id: 'pc', name: 'Alex', profile: { anatomy: ['strap-on'] } },
                { id: 'p1', name: 'Sera' },
            ],
        });
        const legalAfter = listLegalLewdActions(withAnatomy, 'pc', 'p1');
        expect(legalAfter.some(t => t.id === 'penetrate')).toBe(true);
        const okPen = executeLewdAction(withAnatomy, { actorId: 'pc', targetId: 'p1', techniqueId: 'penetrate' });
        expect(okPen.ok).toBe(true);
    });

    it('tracks live Pair Engagement state (act, actIntensity, bindings) and dynamic follow-ups', () => {
        const board = createLewdEncounter({
            seed: 'pair_seed',
            participants: [
                { id: 'pc', name: 'Alex', stamina: 3 },
                { id: 'p1', name: 'Sera', stamina: 3 },
            ],
        });

        // Before pair act, deepen & withdraw are unavailable
        expect(listLegalLewdActions(board, 'pc', 'p1').some(t => t.id === 'deepen')).toBe(false);
        expect(listLegalLewdActions(board, 'pc', 'p1').some(t => t.id === 'withdraw')).toBe(false);
        expect(listLegalLewdActions(board, 'pc', 'p1').some(t => t.id === 'tighten_bindings')).toBe(false);

        // Kiss sets pair act
        const r1 = executeLewdAction(board, { actorId: 'pc', targetId: 'p1', techniqueId: 'kiss' });
        expect(r1.ok).toBe(true);
        expect(r1.board.pairs.length).toBe(1);
        expect(r1.board.pairs[0].act).toBe('kissing');
        expect(r1.board.pairs[0].actIntensity).toBe(1);

        // Now deepen & withdraw are legal
        expect(listLegalLewdActions(r1.board, 'pc', 'p1').some(t => t.id === 'deepen')).toBe(true);
        expect(listLegalLewdActions(r1.board, 'pc', 'p1').some(t => t.id === 'withdraw')).toBe(true);

        const r2 = executeLewdAction(r1.board, { actorId: 'pc', targetId: 'p1', techniqueId: 'deepen' });
        expect(r2.ok).toBe(true);
        expect(r2.board.pairs[0].actIntensity).toBe(2);

        // Bind sets bindings, enabling tighten_bindings
        const r3 = executeLewdAction(r2.board, { actorId: 'pc', targetId: 'p1', techniqueId: 'bind' });
        expect(r3.ok).toBe(true);
        expect(r3.board.pairs[0].bindings?.active).toBe(true);
        expect(listLegalLewdActions(r3.board, 'pc', 'p1').some(t => t.id === 'tighten_bindings')).toBe(true);

        const r4 = executeLewdAction(r3.board, { actorId: 'pc', targetId: 'p1', techniqueId: 'tighten_bindings' });
        expect(r4.ok).toBe(true);
        expect(r4.board.pairs[0].bindings.intensity).toBe(2);

        // Withdraw clears pair act
        const r5 = executeLewdAction(r4.board, { actorId: 'pc', targetId: 'p1', techniqueId: 'withdraw' });
        expect(r5.ok).toBe(true);
        expect(r5.board.pairs[0].act).toBe(null);
        expect(r5.board.pairs[0].actIntensity).toBe(0);
    });

    it('deterministically selects AI actions with chooseLewdAiAction and advances rounds with advanceLewdRound', () => {
        const board = createLewdEncounter({
            seed: 'ai_seed_42',
            participants: [
                { id: 'pc', name: 'Alex', posture: 'follow', poise: 20, maxPoise: 50, hardLimits: ['bondage'] },
                { id: 'p1', name: 'Sera', control: 'ai', posture: 'lead', poise: 40, maxPoise: 50 },
            ],
        });

        const a1 = chooseLewdAiAction(board, 'p1');
        const a2 = chooseLewdAiAction(board, 'p1');
        expect(a1).toEqual(a2);
        expect(a1).not.toBeNull();
        expect(a1.techniqueId).not.toBe('bind'); // respects pc hard limit

        // Apply bindings manually to test ticking in advanceLewdRound
        const withBind = {
            ...board,
            pairs: [{ pairKey: 'p1::pc', aId: 'p1', bId: 'pc', act: null, actIntensity: 0, bindings: { active: true, type: 'restraints', intensity: 1, turnsRemaining: 1 }, pairStance: 'lead' }],
        };
        const adv = advanceLewdRound(withBind);
        expect(adv.ok).toBe(true);
        expect(adv.board.round).toBe(2);
        expect(adv.board.participants[0].poise).toBe(23); // follow poiseRegen +3
        expect(adv.board.pairs[0].bindings).toBe(null); // ticked down and cleared
    });

    it('distinguishes submitLewdEncounter vs surrenderLewdEncounter and supports addLewdParticipant', () => {
        const board = createLewdEncounter({
            participants: [
                { id: 'pc', name: 'Alex' },
                { id: 'p1', name: 'Sera' },
            ],
        });

        const joined = addLewdParticipant(board, { id: 'spec1', name: 'Lyra', spectator: true });
        expect(joined.ok).toBe(true);
        expect(joined.board.participants.length).toBe(3);
        expect(joined.board.participants[2].spectator).toBe(true);
        expect(joined.board.participants[2].profile.anatomy).toEqual([]);

        const sub = submitLewdEncounter(joined.board, 'pc');
        expect(sub.ok).toBe(true);
        expect(sub.board.finished).toBe(true);
        expect(sub.board.outcome).toBe('submitted');
        expect(sub.board.participants[0].submitted).toBe(true);

        const sur = surrenderLewdEncounter(joined.board, 'pc');
        expect(sur.ok).toBe(true);
        expect(sur.board.finished).toBe(true);
        expect(sur.board.outcome).toBe('surrendered');
        expect(sur.board.participants[0].surrendered).toBe(true);
    });

    it('enforces canTriggerLewdTool rules and idempotent triggerSafeWord', () => {
        expect(canTriggerLewdTool({ triggerMode: 'competitions', isContest: false }).allowed).toBe(false);
        expect(canTriggerLewdTool({ triggerMode: 'competitions', isContest: true }).allowed).toBe(true);
        expect(canTriggerLewdTool({ triggerMode: 'competitions', isContest: true, cooldownTurnsRemaining: 2 }).allowed).toBe(false);
        expect(canTriggerLewdTool({ triggerMode: 'off', isContest: true }).allowed).toBe(false);

        const board = createLewdEncounter({ participants: [{ id: 'pc' }, { id: 'p1' }] });
        const stop1 = triggerSafeWord(board, 'Stop now');
        const logLen = stop1.board.log.length;
        const stop2 = triggerSafeWord(stop1.board, 'Stop again');
        expect(stop2.board.finished).toBe(true);
        expect(stop2.board.safeWordTriggered).toBe(true);
        expect(stop2.board.outcome).toBe('stopped');
        expect(stop2.board.log.length).toBe(logLen); // idempotent
    });

    it('supports narrateLewdBeat (modes, fadeToBlack, 50-entry cap) and compileLewdTechniqueWithAi offline fallback', async () => {
        const board = createLewdEncounter({ participants: [{ id: 'pc', name: 'Alex' }, { id: 'p1', name: 'Sera' }] });

        const skipped = await narrateLewdBeat({ board, proseMode: 'off' });
        expect(skipped.skipped).toBe(true);

        const ftb = await narrateLewdBeat({ board, exchangeSummary: 'Alex kissed Sera.', proseMode: 'per-exchange', fadeToBlack: true });
        expect(ftb.fadeToBlack).toBe(true);
        expect(ftb.text).toContain('Fade to Black');
        expect(board.proseLog.length).toBe(1);

        for (let i = 0; i < 55; i++) {
            await narrateLewdBeat({ board, exchangeSummary: `Beat ${i}`, proseMode: 'per-exchange' });
        }
        expect(board.proseLog.length).toBe(50);

        const compiled = await compileLewdTechniqueWithAi({ name: 'Velvet Whisper', description: 'Soft teasing breath.' });
        expect(compiled.fallback).toBe(true);
        expect(compiled.technique.id).toBe('custom_velvet_whisper');
        expect(compiled.technique.name).toBe('Velvet Whisper');
        expect(LEWD_TECHNIQUES.length).toBeGreaterThanOrEqual(14);
    });
});
