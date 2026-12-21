import { describe, it, expect } from 'vitest';
import { createDefaultConfig } from '../src/core/config/blueprints.js';
import { composePromptZones } from '../src/core/prompt/composer.js';
import { buildClerkMessages } from '../src/modules/clerk-protocol.js';
import { buildPostTurnDecisionQuestions } from '../src/core/decisions/decisions.js';
import { narratedCombatModule as nc, isNarratedCombatOn, migrateNarratedCombatToggle } from '../src/modules/narrated-combat.js';

const apply = (state, delta) => nc.apply(state, delta, { seq: 1 }).state;

function narrationConfig() {
    const cfg = createDefaultConfig('full_rpg');
    cfg.modules.combat = true;
    cfg.combat.style = 'narration';
    cfg.modules.narratedCombat = true;
    return cfg;
}

describe('Narrated Combat tracker module', () => {
    it('starts a fight, records enemies and tracks damage by hpDelta', () => {
        let s = apply(nc.empty(), {
            start: { title: 'Ambush at the ford' },
            enemies: [
                { name: 'Goblin Chief', hp: 30, maxHp: 30, defense: 14, stats: { STR: 14, DEX: 12 }, skills: [{ name: 'Cleave', effect: 'hits two adjacent foes' }] },
                { name: 'Goblin Archer', hp: 9, maxHp: 9, defense: 12 },
            ],
        });
        expect(s.active).toBe(true);
        expect(s.round).toBe(1);
        expect(s.enemies).toHaveLength(2);

        s = apply(s, { round: 2, enemies: [{ name: 'goblin chief', hpDelta: -8, statuses: ['Bleeding'] }, { name: 'Goblin Archer', hpDelta: -12 }] });
        const chief = s.enemies.find(e => e.name === 'Goblin Chief');
        const archer = s.enemies.find(e => e.name === 'Goblin Archer');
        expect(chief.hp).toBe(22);
        expect(chief.maxHp).toBe(30);
        expect(chief.statuses).toEqual(['Bleeding']);
        expect(chief.skills.map(k => k.name)).toEqual(['Cleave']);
        expect(archer.hp).toBe(0);
        expect(archer.state).toBe('down');
        expect(s.round).toBe(2);
    });

    it('merges skills by name and keeps stats stable unless sent', () => {
        let s = apply(nc.empty(), { enemies: [{ name: 'Wraith', hp: 20, stats: { WIS: 16 }, skills: ['Chill Touch'] }] });
        expect(s.active).toBe(true); // enemies alone start a fight
        s = apply(s, { enemies: [{ name: 'Wraith', skills: [{ name: 'chill touch', effect: 'cold damage' }, { name: 'Wail' }] }] });
        const w = s.enemies[0];
        expect(w.skills).toEqual([{ name: 'Chill Touch', effect: 'cold damage' }, { name: 'Wail', effect: '' }]);
        expect(w.stats).toEqual({ WIS: 16 });
        expect(w.maxHp).toBe(20);
    });

    it('ends a fight and keeps a short record of the last one', () => {
        let s = apply(nc.empty(), { start: { title: 'Bar brawl' }, enemies: [{ name: 'Thug', hp: 5 }] });
        s = apply(s, { end: { outcome: 'victory', summary: 'The thugs scatter.' } });
        expect(s.active).toBe(false);
        expect(s.lastEnded).toMatchObject({ title: 'Bar brawl', outcome: 'victory' });
        s = apply(s, { start: { title: 'Round two' } });
        expect(s.enemies).toEqual([]);
        expect(s.title).toBe('Round two');
    });

    it('supports manual edits from the HUD (nextRound, revive)', () => {
        let s = apply(nc.empty(), { enemies: [{ name: 'Ogre', hp: 2, maxHp: 40 }] });
        s = apply(s, { enemies: [{ name: 'Ogre', hpDelta: -5 }] });
        expect(s.enemies[0]).toMatchObject({ hp: 0, state: 'down' });
        s = apply(s, { enemies: [{ name: 'Ogre', state: 'fighting' }], nextRound: true });
        expect(s.enemies[0].state).toBe('fighting');
        expect(s.enemies[0].hp).toBe(1);
        expect(s.round).toBe(2);
    });

    it('projects an active fight into the narrator prompt', () => {
        const s = apply(nc.empty(), { start: { title: 'Duel' }, enemies: [{ name: 'Knight', hp: 12, maxHp: 20, defense: 17, skills: [{ name: 'Shield Bash', effect: 'stun 1 round' }] }] });
        const p = nc.projectForPrompt(s, { defenseLabel: 'AC' });
        expect(p.fullText).toContain('<Narrated_Combat round="1" title="Duel">');
        expect(p.fullText).toContain('Knight: HP 12/20 · AC 17');
        expect(p.fullText).toContain('Shield Bash (stun 1 round)');
        expect(nc.projectForPrompt(apply(s, { end: { outcome: 'victory' } }))).toBeNull();
    });
});

describe('Narrated Combat wiring', () => {
    it('has its own module toggle, independent of the combat boards', () => {
        const cfg = narrationConfig();
        expect(isNarratedCombatOn(cfg)).toBe(true);
        // Combat boards module off, any style: still tracked.
        const solo = { ...cfg, modules: { ...cfg.modules, combat: false }, combat: { ...cfg.combat, style: 'tactical' } };
        expect(isNarratedCombatOn(solo)).toBe(true);
        // Combat boards on with another style: the toggle still decides.
        expect(isNarratedCombatOn({ ...cfg, combat: { ...cfg.combat, style: 'tactical' } })).toBe(true);
        expect(isNarratedCombatOn({ ...cfg, modules: { ...cfg.modules, narratedCombat: false } })).toBe(false);
        // Pauses while a board is open.
        expect(isNarratedCombatOn(cfg, { combatBoardActive: true })).toBe(false);
        expect(isNarratedCombatOn({ ...cfg, _combatBoardActive: true })).toBe(false);
    });

    it('is off by default in new configs', () => {
        for (const bp of ['lite_rp', 'narrative_adventure', 'full_rpg']) {
            expect(isNarratedCombatOn(createDefaultConfig(bp))).toBe(false);
        }
    });

    it('keeps the old rule for configs saved before the toggle, and migrates them', () => {
        const legacy = () => {
            const cfg = createDefaultConfig('full_rpg');
            delete cfg.modules.narratedCombat;
            cfg.combat.style = 'narration';
            return cfg;
        };
        expect(isNarratedCombatOn(legacy())).toBe(true);
        expect(isNarratedCombatOn({ ...legacy(), combat: { style: 'tactical' } })).toBe(false);

        expect(migrateNarratedCombatToggle(legacy()).modules.narratedCombat).toBe(true);
        const offStyle = legacy(); offStyle.combat.style = 'tactical';
        expect(migrateNarratedCombatToggle(offStyle).modules.narratedCombat).toBe(false);
        const offTracker = legacy(); offTracker.combat.narratedTracker = false;
        expect(migrateNarratedCombatToggle(offTracker).modules.narratedCombat).toBe(false);
        const noBoards = legacy(); noBoards.modules.combat = false;
        expect(migrateNarratedCombatToggle(noBoards).modules.narratedCombat).toBe(false);
        // Already migrated / explicitly set: untouched.
        const set = createDefaultConfig('lite_rp'); set.modules.narratedCombat = true;
        expect(migrateNarratedCombatToggle(set).modules.narratedCombat).toBe(true);
    });

    it('adds the RNG queue when only the tracker is on', () => {
        const cfg = createDefaultConfig('lite_rp');
        cfg.diceStrictness = 'dramatic';
        cfg.modules.narratedCombat = true;
        const composed = composePromptZones({ config: cfg, state: {}, modules: {} });
        expect(JSON.stringify(composed)).toContain('RNG_QUEUE');
        cfg.modules.narratedCombat = false;
        expect(JSON.stringify(composePromptZones({ config: cfg, state: {}, modules: {} }))).not.toContain('RNG_QUEUE');
    });

    it('adds the narratedCombat schema, rules and snapshot to the Clerk prompt', () => {
        const cfg = narrationConfig();
        const state = { narratedCombat: apply(nc.empty(), { enemies: [{ name: 'Bandit', hp: 10 }] }) };
        const [sys, user] = buildClerkMessages({ config: cfg, state, latestAssistantText: 'The bandit swings.' });
        expect(sys.content).toContain('"narratedCombat"');
        expect(sys.content).toContain('Narrated Combat: when hostilities begin');
        expect(user.content).toContain('"narratedCombat":{"active":true');

        const off = { ...cfg, modules: { ...cfg.modules, narratedCombat: false } };
        const [sys2] = buildClerkMessages({ config: off, state, latestAssistantText: 'x' });
        expect(sys2.content).not.toContain('"narratedCombat"');
    });

    it('respects the Decisions gatekeeper allow-list', () => {
        const cfg = narrationConfig();
        const [sys] = buildClerkMessages({ config: cfg, state: {}, latestAssistantText: 'x', allowedModules: ['world'] });
        expect(sys.content).not.toContain('"narratedCombat"');
        cfg.decisions = { ...(cfg.decisions || {}), tasks: { clerkGatekeeper: { enabled: true } } };
        const { meta } = buildPostTurnDecisionQuestions({ config: cfg, state: {} });
        expect(meta.clerkModules).toContain('narratedCombat');
    });

    it('injects the fight into the dynamic zone for the narrator', () => {
        const cfg = narrationConfig();
        const state = { narratedCombat: apply(nc.empty(), { enemies: [{ name: 'Bandit', hp: 10, maxHp: 10 }] }) };
        const out = composePromptZones({ config: cfg, state, modules: { narratedCombat: nc }, userName: 'Alex' });
        expect(out.dynamicText).toContain('<Narrated_Combat');
        expect(out.dynamicText).toContain('Bandit: HP 10/10');
        const board = composePromptZones({ config: cfg, state, modules: { narratedCombat: nc }, userName: 'Alex', combatBoardActive: true });
        expect(board.dynamicText).not.toContain('<Narrated_Combat');
    });
});
