import { describe, it, expect } from 'vitest';
import { createEncounter, executeAction, endTurn } from '../src/core/combat/combat-engine.js';
import { STARTER_SKILLS } from '../src/core/rulesets/skill-registry.js';
import {
    describeStatus,
    hpTier,
    tokenHtml,
    unitCardHtml,
    turnRailHtml,
    computeTargetHighlights,
    skillReachRange,
    hpDeltas,
} from '../src/ui/combat-board-view.js';

const hero = (extra = {}) => ({ id: 'pc', name: 'Hero', side: 'ally', hp: 30, maxHp: 30, ac: 14, atkBonus: 5, damage: '1d8+3', move: 5, x: 1, y: 1, ...extra });
const friend = (extra = {}) => ({ id: 'ally', name: 'Mira', side: 'ally', hp: 10, maxHp: 24, ac: 12, atkBonus: 3, damage: '1d6', move: 5, x: 1, y: 2, ...extra });
const orc = (extra = {}) => ({ id: 'orc', name: 'Orc', side: 'enemy', hp: 40, maxHp: 40, ac: 8, atkBonus: 3, damage: '1d6', move: 5, x: 2, y: 1, ...extra });
const far = (extra = {}) => ({ id: 'far', name: 'Archer', side: 'enemy', hp: 20, maxHp: 20, ac: 12, atkBonus: 3, damage: '1d6', move: 5, x: 9, y: 9, ...extra });

function board(units, opts = {}) {
    return createEncounter({ seed: 'view', units, skills: STARTER_SKILLS, ...opts });
}

describe('status display', () => {
    it('classifies buffs, debuffs and durations', () => {
        expect(describeStatus('defending').kind).toBe('buff');
        expect(describeStatus('Stunned').kind).toBe('debuff');
        const buff = describeStatus({ name: 'Shield of Faith', acBonus: 2, rounds: 3 });
        expect(buff).toMatchObject({ kind: 'buff', rounds: 3 });
        expect(buff.tip).toMatch(/\+2 AC/);
        expect(describeStatus({ name: 'Venom', dotDice: '1d4', rounds: 2 }).kind).toBe('debuff');
        expect(describeStatus({ name: 'Hex', attackBonus: -2 }).kind).toBe('debuff');
    });

    it('picks an HP tier for bar colour', () => {
        expect(hpTier({ hp: 30, maxHp: 30 })).toBe('ok');
        expect(hpTier({ hp: 10, maxHp: 30 })).toBe('hurt');
        expect(hpTier({ hp: 3, maxHp: 30 })).toBe('crit');
    });
});

describe('tokens and unit card', () => {
    it('draws HP bars, status dots and the hit chance on tokens', () => {
        const b = board([hero({ statuses: [{ name: 'Bless', attackBonus: 1, rounds: 2 }] }), orc()]);
        const pc = b.units.find(u => u.id === 'pc');
        const html = tokenHtml(b, pc, { selected: true, target: { legal: true, hitPct: 65 } });
        expect(html).toMatch(/gf-bar-hp/);
        expect(html).toMatch(/aria-valuenow="30"/);
        expect(html).toMatch(/gf-tok-dot gf-status-buff/);
        expect(html).toMatch(/65%/);
        expect(html).toMatch(/gf-token-selected/);
    });

    it('shows vitals, effective AC, budget, statuses and skills on the card', () => {
        const b = board([hero({ skillIds: ['power_strike'], statuses: ['defending', { name: 'Shield', acBonus: 2, rounds: 2 }] }), orc()]);
        const pc = b.units.find(u => u.id === 'pc');
        const html = unitCardHtml(b, pc, { heading: 'Acting' });
        expect(html).toMatch(/30\/30/);
        expect(html).toMatch(/AC 16/);
        expect(html).toMatch(/Defending/);
        expect(html).toMatch(/Power Strike/);
        expect(html).toMatch(/Move 5/);
    });

    it('escapes unit names', () => {
        const b = board([hero({ name: '<b>"x"</b>' }), orc()]);
        const html = unitCardHtml(b, b.units[0]) + tokenHtml(b, b.units[0]);
        expect(html).not.toMatch(/<b>/);
    });
});

describe('turn rail', () => {
    it('in initiative mode lists the active unit first with its roll', () => {
        const b = board([hero({ init: 30 }), orc({ init: -30 })], { turnStyle: 'initiative' });
        const html = turnRailHtml(b);
        expect(html.indexOf('Hero')).toBeLessThan(html.indexOf('Orc'));
        expect(html).toMatch(/gf-rail-active[^>]*data-inspect-id="pc"/);
        expect(html).toMatch(/gf-rail-init/);
    });

    it('in phased mode groups sides and marks finished units', () => {
        const b = board([hero(), friend(), orc()]);
        const done = endTurn(b, 'pc').board;
        const html = turnRailHtml(done);
        expect(html).toMatch(/Now: Allies/);
        expect(html).toMatch(/gf-rail-done[^>]*data-inspect-id="pc"/);
    });
});

describe('target highlighting', () => {
    it('marks enemies in reach as legal and far ones with the reason', () => {
        const b = board([hero(), orc(), far()]);
        const pc = b.units.find(u => u.id === 'pc');
        const t = computeTargetHighlights(b, pc, { type: 'multiattack' });
        expect(t.get('orc')).toMatchObject({ legal: true });
        expect(t.get('orc').hitPct).toBeGreaterThan(0);
        expect(t.get('far').legal).toBe(false);
        expect(t.get('far').reason).toMatch(/range/i);
        expect(t.has('pc')).toBe(false);
    });

    it('for a heal, highlights allies and not enemies', () => {
        const b = board([hero({ skillIds: ['mend_wounds'] }), friend(), orc()]);
        const pc = b.units.find(u => u.id === 'pc');
        const t = computeTargetHighlights(b, pc, { type: 'skill', skillId: 'mend_wounds' });
        expect(t.has('orc')).toBe(false);
        expect(t.has('ally')).toBe(true);
        expect(skillReachRange(b, pc, { type: 'skill', skillId: 'mend_wounds' })).toBeGreaterThanOrEqual(1);
    });
});

describe('damage floaters', () => {
    it('reports HP change between boards', () => {
        const b = board([hero(), orc({ ac: 1 })]);
        const r = executeAction(b, { actorId: 'pc', type: 'attack', targetId: 'orc' });
        expect(r.ok).toBe(true);
        const d = hpDeltas(b, r.board);
        expect(d.get('orc')).toBeLessThan(0);
        expect(d.has('pc')).toBe(false);
    });
});
