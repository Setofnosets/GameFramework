import { describe, it, expect } from 'vitest';
import {
    createEmptyClassState,
    resolveHighestEnemyTier,
    applyMasteryTick,
    applyCombatMasteryTick,
    evaluateAmbitionStatus,
} from '../src/core/class-system/engine.js';
import { classSystemModule } from '../src/modules/class-system-module.js';
import {
    customTrackersModule,
    TRACKER_TEMPLATES,
    resolveAllTrackers,
} from '../src/modules/custom-trackers.js';
import { buildClerkMessages } from '../src/modules/clerk-protocol.js';

describe('Class System Mastery Parity (Combat-Multihog)', () => {
    it('resolves highest enemy tier, scales by masterySpeed, caps narrative turns at +25, and auto-evaluates mechanical Ambition steps', () => {
        expect(resolveHighestEnemyTier({ enemies: [{ tier: 'minion' }, { tier: 'elite' }, { isBoss: true }] })).toBe('boss');
        expect(resolveHighestEnemyTier({ enemies: [{ tier: 'legendary' }, { tier: 'soldier' }] })).toBe('legendary');

        let st = createEmptyClassState('Warrior');
        st.ambition = {
            targetName: 'Vanguard',
            targetClassId: 'vanguard',
            kind: 'promotion',
            status: 'active',
            steps: [
                { id: 'm1', label: 'Reach 25 mastery', type: 'mechanical', rule: { kind: 'mastery', min: 25 }, done: false },
            ],
        };

        // Combat vs Elite (+12) + 4 class skill uses (capped at +9) = +21; at 1.5x speed -> +32
        const combatRes = applyCombatMasteryTick(st, {
            enemies: [{ tier: 'soldier' }, { tier: 'elite' }],
            outcome: 'victory',
            skillUses: 4,
            masterySpeed: 1.5,
        });
        expect(combatRes.enemyTier).toBe('elite');
        expect(combatRes.combatTick).toBe(12);
        expect(combatRes.skillUseTick).toBe(9);
        expect(combatRes.state.mastery).toBe(32);
        expect(combatRes.state.tier).toBe('apprentice');
        expect(combatRes.state.ambition.status).toBe('ready');
        expect(combatRes.state.recentEvents.length).toBe(1);

        // Narrative cap clamps raw delta > 25 to 25
        const capped = applyMasteryTick(createEmptyClassState('Warrior'), 60, { narrativeCap: true, masterySpeed: 1 });
        expect(capped.state.mastery).toBe(25);
        expect(evaluateAmbitionStatus(combatRes.state).status).toBe('ready');
    });

    it('dedupes Clerk mastery_progress when inline narrator annotation already fired for the same message', () => {
        let cs = classSystemModule.apply(classSystemModule.empty(), { transition: { targetName: 'Warrior', kind: 'base' } }, {}).state;
        // Inline annotation (source: 'system') fires for msg_42
        cs = classSystemModule.apply(cs, {
            msgUid: 'msg_42',
            events: [{ type: 'mastery_progress', amount: 'moderate', reason: 'Focused spar' }],
        }, { source: 'system', config: { classSystem: { masterySpeed: 1 } } }).state;
        expect(cs.state.mastery).toBe(12);

        // Clerk tries to emit mastery_progress for the same msg_42 -> skipped!
        const res = classSystemModule.apply(cs, {
            msgUid: 'msg_42',
            events: [{ type: 'mastery_progress', amount: 'moderate', reason: 'Duplicate' }],
        }, { source: 'clerk', config: { classSystem: { masterySpeed: 1 } } });
        expect(res.state.state.mastery).toBe(12);
        expect(res.notes.some(n => n.includes('Skipped duplicate'))).toBe(true);
    });
});

describe('Custom & Dynamic Plot-Spawned Trackers (Temporary & Permanent)', () => {
    it('enforces maxTemporary & maxPermanent caps, protects locked trackers from Clerk retirement, and supports Promote/Archive/Restore', () => {
        const cfg = { customTrackers: { dynamicEnabled: true, maxTemporary: 2, maxPermanent: 1, schemas: [] } };
        let st = customTrackersModule.empty();

        // Spawn 3 temporary (cap 2) + 2 permanent (cap 1) via Clerk
        const res = customTrackersModule.apply(st, {
            spawnTrackers: [
                { ...TRACKER_TEMPLATES.heist_alert, name: 'Heist 1', id: 'h1', scope: 'temporary' },
                { ...TRACKER_TEMPLATES.investigation, name: 'Case 2', id: 'h2', scope: 'temporary' },
                { ...TRACKER_TEMPLATES.countdown_clock, name: 'Clock 3', id: 'h3', scope: 'temporary' },
                { ...TRACKER_TEMPLATES.curse_corruption, name: 'Curse 1', id: 'p1', scope: 'permanent' },
                { ...TRACKER_TEMPLATES.base_ship, name: 'Ship 2', id: 'p2', scope: 'permanent' },
            ],
        }, { source: 'clerk', config: cfg, seq: 1 });
        st = res.state;

        const active = resolveAllTrackers(st, cfg).filter(t => t.status === 'active');
        expect(active.filter(t => t.scope === 'temporary')).toHaveLength(2);
        expect(active.filter(t => t.scope === 'permanent')).toHaveLength(1);
        expect(st.dynamicTrackers.h3).toBeUndefined();
        expect(st.dynamicTrackers.p2).toBeUndefined();

        // Lock h1 -> Clerk cannot retire it
        st = customTrackersModule.apply(st, { toggleLock: 'h1' }, { source: 'user', config: cfg }).state;
        const retireRes = customTrackersModule.apply(st, { retireTrackers: [{ id: 'h1', reason: 'done' }, { id: 'h2', reason: 'solved' }] }, { source: 'clerk', config: cfg });
        st = retireRes.state;
        expect(st.dynamicTrackers.h1.status).toBe('active');
        expect(st.dynamicTrackers.h2.status).toBe('archived');

        // Promote h1 Temp -> Perm & update checklist/meter values
        st = customTrackersModule.apply(st, {
            promoteTracker: { id: 'h1', scope: 'permanent' },
            trackers: { h1: { alert: 45, objectives: [{ label: 'Bypass outer gate', done: true }] } },
        }, { source: 'user', config: cfg }).state;

        const proj = customTrackersModule.projectForPrompt(st, { config: cfg });
        expect(proj.fullText).toContain('[PERM] [Heist 1]');
        expect(proj.fullText).toContain('Alarm Level: 45/100');
        expect(proj.fullText).toContain('[x] Bypass outer gate');
        expect(proj.fullText).not.toContain('Case 2'); // archived never injected

        // Restore h2
        st = customTrackersModule.apply(st, { restoreTracker: 'h2' }, { source: 'user', config: cfg }).state;
        expect(st.dynamicTrackers.h2.status).toBe('active');
    });

    it('includes dynamic tracker caps, anti-duplication rubric, and earned-only mastery rubric in Clerk prompt', () => {
        const msgs = buildClerkMessages({
            config: {
                modules: { customTrackers: true, classSystem: true },
                customTrackers: { dynamicEnabled: true, maxTemporary: 3, maxPermanent: 2, schemas: [] },
            },
            state: { customTrackers: customTrackersModule.empty() },
        });
        expect(msgs[0].content).toContain('"spawnTrackers"');
        expect(msgs[0].content).toContain('Temporary 0/3, Permanent 0/2');
        expect(msgs[0].content).toContain('do not re-track what World State, Bonds, Quests, Factions or Class Mastery already hold');
        expect(msgs[0].content).toContain('Class Mastery Rubric (Earned-Only)');
    });
});
