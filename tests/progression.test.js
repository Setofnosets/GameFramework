import { describe, it, expect } from 'vitest';
import { RULESET_PACKS, createBlankCustomSchema } from '../src/core/rulesets/rulesets.js';
import {
    normalizeProgression,
    buildProgressionRules,
    ensureUnitProgression,
    grantLevelPoints,
    grantRetroactivePoints,
    grantPoints,
    spendPoints,
    respecUnit,
    unspentSummary,
    computePoolGrantForLevel,
    getProgressionPreset,
    hasRetroactiveGrantAvailable,
} from '../src/core/rulesets/progression.js';
import { rpgSheetModule } from '../src/modules/rpg-sheet.js';

function customSchema(progression) {
    const sc = createBlankCustomSchema('Wasteland');
    sc.attributes = [
        { id: 'GRIT', label: 'Grit', default: 5, min: 0, max: 8 },
        { id: 'WITS', label: 'Wits', default: 4, min: 0, max: 10 },
    ];
    sc.skills = ['Scavenging', 'Barter'];
    sc.progression = progression;
    return sc;
}

const ATTR_POOL = { id: 'attr', label: 'Attribute Points', target: 'attributes', perLevel: '2', cost: '1' };
const SKILL_POOL = { id: 'skill', label: 'Skill Ranks', target: 'skills', perLevel: '1 + mod.WITS', cost: '1', maxRank: 'level + 1', trainCost: 2 };

function unitAt(level, extra = {}) {
    return { name: 'Ash', level, attributes: { GRIT: 5, WITS: 4 }, skills: [{ name: 'Barter', statId: '', bonus: 1 }], ...extra };
}

describe('progression config', () => {
    it('normalizes pools and drops duplicates', () => {
        const p = normalizeProgression({ enabled: 1, pools: [{ label: 'Stat Pts' }, { id: 'stat_pts' }, { target: 'skills', maxRank: '' }] });
        expect(p.enabled).toBe(true);
        expect(p.pools.map(x => x.id)).toEqual(['stat_pts', 'pool_3']);
        expect(p.pools[0]).toMatchObject({ target: 'attributes', perLevel: '0', cost: '1', everyNLevels: 1, maxPerLevel: null });
        expect(p.pools[1].maxRank).toBe(null);
    });

    it('ships disabled presets for the built-in systems', () => {
        for (const id of Object.keys(RULESET_PACKS)) {
            const preset = getProgressionPreset(id);
            expect(preset.enabled).toBe(false);
            expect(preset.pools.length).toBeGreaterThan(0);
        }
    });

    it('evaluates per-level formulas and every-N-level steps', () => {
        const rules = buildProgressionRules(customSchema({ enabled: true, pools: [ATTR_POOL, { ...SKILL_POOL, everyNLevels: 2 }] }));
        const u = unitAt(1);
        expect(computePoolGrantForLevel(rules.pools[0], u, rules, 2)).toBe(2);
        expect(computePoolGrantForLevel(rules.pools[1], u, rules, 3)).toBe(0);
        expect(computePoolGrantForLevel(rules.pools[1], u, rules, 4)).toBe(5); // 1 + WITS(4) with direct mods
        expect(computePoolGrantForLevel(rules.pools[0], u, rules, 1)).toBe(0);
    });
});

describe('granting', () => {
    const rules = buildProgressionRules(customSchema({ enabled: true, pools: [ATTR_POOL] }));

    it('grants every level crossed exactly once, even on multi-level jumps', () => {
        const u = unitAt(1);
        ensureUnitProgression(u, rules);
        u.level = 4;
        expect(grantLevelPoints(u, rules)).toHaveLength(3);
        expect(u.progression.pools.attr).toEqual({ earned: 6, unspent: 6 });
        expect(grantLevelPoints(u, rules)).toHaveLength(0);
        u.level = 3; // level drop keeps points, no double grant on re-raise
        u.level = 4;
        grantLevelPoints(u, rules);
        expect(u.progression.pools.attr.earned).toBe(6);
    });

    it('starts mid-campaign units at their current level and offers a retroactive grant', () => {
        const u = unitAt(5);
        ensureUnitProgression(u, rules);
        expect(grantLevelPoints(u, rules)).toHaveLength(0);
        expect(hasRetroactiveGrantAvailable(u, rules)).toBe(true);
        grantRetroactivePoints(u, rules);
        expect(u.progression.pools.attr.unspent).toBe(8);
        expect(hasRetroactiveGrantAvailable(u, rules)).toBe(false);
        grantRetroactivePoints(u, rules);
        expect(u.progression.pools.attr.unspent).toBe(8);
    });

    it('includes the creation budget in the retroactive grant', () => {
        const r = buildProgressionRules(customSchema({ enabled: true, pools: [{ ...ATTR_POOL, atCreation: 4 }] }));
        const u = unitAt(1);
        grantRetroactivePoints(u, r);
        expect(u.progression.pools.attr.unspent).toBe(4);
    });

    it('manual grants can remove unspent points but never go negative', () => {
        const u = unitAt(1);
        grantPoints(u, rules, 'attr', 3);
        const res = grantPoints(u, rules, 'attr', -5);
        expect(res.amount).toBe(-3);
        expect(u.progression.pools.attr).toEqual({ earned: 0, unspent: 0 });
    });

    it('resets when the system changes', () => {
        const u = unitAt(1);
        grantPoints(u, rules, 'attr', 3);
        const other = buildProgressionRules({ ...customSchema({ enabled: true, pools: [ATTR_POOL] }), id: 'other' });
        ensureUnitProgression(u, other);
        expect(u.progression.systemId).toBe('other');
        expect(u.progression.pools.attr.unspent).toBe(0);
    });
});

describe('spending', () => {
    const rules = buildProgressionRules(customSchema({ enabled: true, respec: true, pools: [{ ...ATTR_POOL, cost: 'max(1, val - 5)', maxPerLevel: 2 }, SKILL_POOL] }));

    it('enforces cost formula, max and per-level caps all-or-nothing', () => {
        const u = unitAt(2);
        grantPoints(u, rules, 'attr', 10);
        let res = spendPoints(u, rules, 'attr', { GRIT: 3 });
        expect(res.ok).toBe(false);
        expect(u.attributes.GRIT).toBe(5);
        expect(u.progression.pools.attr.unspent).toBe(10);

        res = spendPoints(u, rules, 'attr', { GRIT: 2 });
        expect(res.ok).toBe(true);
        expect(res.cost).toBe(2); // 5→6 costs 1, 6→7 costs 1
        expect(u.attributes.GRIT).toBe(7);
        expect(res.summary).toBe('Raised GRIT 5→7');

        u.level = 3;
        res = spendPoints(u, rules, 'attr', { GRIT: 2 });
        expect(res.ok).toBe(false); // 7→8 ok, 8→9 over max 8
        expect(res.errors.join(' ')).toMatch(/capped at 8/);
        res = spendPoints(u, rules, 'attr', { GRIT: 1 });
        expect(res.cost).toBe(2);
        expect(u.progression.pools.attr.unspent).toBe(6);
    });

    it('refuses to overspend and unknown targets', () => {
        const u = unitAt(2);
        grantPoints(u, rules, 'attr', 1);
        expect(spendPoints(u, rules, 'attr', { WITS: 2 }).errors.join()).toMatch(/Not enough/);
        expect(spendPoints(u, rules, 'attr', { LUCK: 1 }).ok).toBe(false);
    });

    it('buys skill ranks with a rank cap and trains schema skills', () => {
        const u = unitAt(2);
        grantPoints(u, rules, 'skill', 10);
        expect(spendPoints(u, rules, 'skill', { Barter: 4 }).ok).toBe(false); // cap level+1 = 3
        let res = spendPoints(u, rules, 'skill', { Barter: 3 });
        expect(res.ok).toBe(true);
        expect(u.skills[0].bonus).toBe(4);
        res = spendPoints(u, rules, 'skill', { Scavenging: 1 });
        expect(res.ok).toBe(true);
        expect(res.cost).toBe(3); // train 2 + rank 1
        expect(u.skills.find(s => s.name === 'Scavenging').bonus).toBe(1);
        expect(spendPoints(u, rules, 'skill', { Piloting: 1 }).ok).toBe(false);
    });

    it('respec reverts purchases by delta and refunds', () => {
        const u = unitAt(2);
        grantPoints(u, rules, 'attr', 2);
        grantPoints(u, rules, 'skill', 5);
        spendPoints(u, rules, 'attr', { WITS: 2 });
        spendPoints(u, rules, 'skill', { Scavenging: 1 });
        u.attributes.WITS += 1; // GM edit after the purchase is kept
        const res = respecUnit(u, rules);
        expect(res.ok).toBe(true);
        expect(u.attributes.WITS).toBe(5);
        expect(u.skills.map(s => s.name)).toEqual(['Barter']);
        expect(u.progression.pools.attr.unspent).toBe(2);
        expect(u.progression.pools.skill.unspent).toBe(5);
        expect(u.progression.ledger).toEqual([]);
    });

    it('respec is refused when the system disables it', () => {
        const r = buildProgressionRules(customSchema({ enabled: true, pools: [ATTR_POOL] }));
        const u = unitAt(2);
        grantPoints(u, r, 'attr', 1);
        spendPoints(u, r, 'attr', { WITS: 1 });
        expect(respecUnit(u, r).ok).toBe(false);
    });
});

describe('rpgSheet integration', () => {
    const schema = customSchema({ enabled: true, aiBonusAwards: false, pools: [ATTR_POOL] });

    function sheetWith(schemaArg = schema) {
        let state = rpgSheetModule.empty();
        state.pc.level = 1;
        state = rpgSheetModule.apply(state, { applySchema: schemaArg }, { source: 'user' }).state;
        return state;
    }

    it('snapshots rules on applySchema and grants on level-up deltas', () => {
        let state = sheetWith();
        expect(state.progressionRules.enabled).toBe(true);
        state.pc.classId = 'my_dynamic_class';
        state.pc.xp = 100;
        state.pc.pendingLevelUp = true;
        state = rpgSheetModule.apply(state, { levelUp: {} }, { source: 'user' }).state;
        expect(state.pc.level).toBe(2);
        expect(state.pc.progression.pools.attr.unspent).toBe(2);

        state = rpgSheetModule.apply(state, { pc: { level: 4 } }, { source: 'clerk' }).state;
        expect(state.pc.progression.pools.attr.unspent).toBe(6);
    });

    it('only lets the player spend, and gates AI awards behind the toggle', () => {
        let state = sheetWith();
        state = rpgSheetModule.apply(state, { grantPoints: { pool: 'attr', amount: 2 } }, { source: 'user' }).state;
        let res = rpgSheetModule.apply(state, { spendPoints: { pool: 'attr', changes: { GRIT: 1 } } }, { source: 'clerk' });
        expect(res.state.pc.attributes.GRIT).toBe(5);
        res = rpgSheetModule.apply(state, { awardPoints: { pool: 'attr', amount: 3 } }, { source: 'clerk' });
        expect(res.state.pc.progression.pools.attr.unspent).toBe(2);

        res = rpgSheetModule.apply(state, { spendPoints: { pool: 'attr', changes: { GRIT: 1 } } }, { source: 'user' });
        expect(res.state.pc.attributes.GRIT).toBe(6);
        expect(res.applied.join(' ')).toMatch(/Raised GRIT 5→6/);

        let aiState = sheetWith(customSchema({ enabled: true, aiBonusAwards: true, pools: [ATTR_POOL] }));
        aiState = rpgSheetModule.apply(aiState, { awardPoints: { pool: 'attr', amount: 3, reason: 'Heroic deed' } }, { source: 'clerk' }).state;
        expect(aiState.pc.progression.pools.attr.unspent).toBe(3);
    });

    it('shows unspent points and the last growth in the prompt', () => {
        let state = sheetWith();
        state = rpgSheetModule.apply(state, { grantPoints: { pool: 'attr', amount: 3 } }, { source: 'user' }).state;
        state = rpgSheetModule.apply(state, { spendPoints: { pool: 'attr', changes: { WITS: 1 } } }, { source: 'user' }).state;
        const proj = rpgSheetModule.projectForPrompt(state, { schema });
        expect(proj.fullText).toMatch(/Unspent: 2 Attribute Points/);
        expect(proj.fullText).toMatch(/Last growth \(Lv\.1, chosen by player\): Raised WITS 4→5/);
        expect(unspentSummary(state.pc, state.progressionRules)).toBe('2 Attribute Points');
    });

    it('does nothing when progression is disabled', () => {
        let state = sheetWith(customSchema({ enabled: false, pools: [ATTR_POOL] }));
        state = rpgSheetModule.apply(state, { pc: { level: 5 } }, { source: 'user' }).state;
        expect(state.pc.progression).toBeUndefined();
        const proj = rpgSheetModule.projectForPrompt(state, { schema });
        expect(proj.fullText).not.toMatch(/Unspent/);
    });

    it('grants party members on level change and supports retroactive reset for new characters', () => {
        let state = sheetWith();
        state = rpgSheetModule.apply(state, { partyAdd: [{ name: 'Rook', level: 3, attributes: { GRIT: 4, WITS: 4 } }] }, { source: 'user' }).state;
        expect(state.party.rook.progression.baseLevel).toBe(3);
        state = rpgSheetModule.apply(state, { partyUpdate: { key: 'rook', patch: { level: 4 } } }, { source: 'clerk' }).state;
        expect(state.party.rook.progression.pools.attr.unspent).toBe(2);
        state = rpgSheetModule.apply(state, { grantRetroactive: { unit: 'rook', reset: true } }, { source: 'user' }).state;
        expect(state.party.rook.progression.pools.attr.unspent).toBe(6);
    });
});

describe('clerk prompt', () => {
    it('advertises awardPoints only when AI bonus awards are on', async () => {
        const { buildClerkMessages } = await import('../src/modules/clerk-protocol.js');
        const mk = (progression) => {
            let state = rpgSheetModule.empty();
            state = rpgSheetModule.apply(state, { applySchema: customSchema(progression) }, { source: 'user' }).state;
            return buildClerkMessages({ config: { modules: { rpgSheet: true } }, state: { rpgSheet: state } }).map(m => m.content).join('\n');
        };
        const off = mk({ enabled: true, aiBonusAwards: false, pools: [ATTR_POOL] });
        expect(off).not.toMatch(/awardPoints/);
        expect(off).toMatch(/Point allocation is on/);
        const on = mk({ enabled: true, aiBonusAwards: true, pools: [ATTR_POOL] });
        expect(on).toMatch(/"awardPoints"/);
        expect(on).toMatch(/attr = Attribute Points/);
        expect(mk({ enabled: false, pools: [ATTR_POOL] })).not.toMatch(/Point allocation is on/);
    });
});

describe('library round trip', () => {
    it('keeps the allocation in build snapshots and restores it for the same system', async () => {
        const { extractCharacterFromSheetUnit, libraryRecordToSheetUnit } = await import('../src/core/entities/character-library.js');
        const schema = customSchema({ enabled: true, pools: [ATTR_POOL] });
        let state = rpgSheetModule.empty();
        state = rpgSheetModule.apply(state, { applySchema: schema }, { source: 'user' }).state;
        state = rpgSheetModule.apply(state, { pc: { level: 3 } }, { source: 'user' }).state;
        state = rpgSheetModule.apply(state, { spendPoints: { pool: 'attr', changes: { WITS: 2 } } }, { source: 'user' }).state;

        const rec = extractCharacterFromSheetUnit(state.pc, { includeBuildSnapshot: true, rulesetId: schema.id });
        expect(rec.buildSnapshot.progression.pools.attr.unspent).toBe(2);
        const unit = libraryRecordToSheetUnit(rec, { schema });
        expect(unit.progression.systemId).toBe(schema.id);

        let fresh = rpgSheetModule.apply(rpgSheetModule.empty(), { applySchema: schema }, { source: 'user' }).state;
        fresh = rpgSheetModule.apply(fresh, { pc: { level: 3, attributes: unit.attributes } }, { source: 'user' }).state;
        fresh = rpgSheetModule.apply(fresh, { restoreProgression: { unit: 'pc', progression: unit.progression } }, { source: 'user' }).state;
        expect(fresh.pc.progression.pools.attr).toEqual({ earned: 4, unspent: 2 });
        expect(fresh.pc.progression.ledger).toHaveLength(1);
    });
});

describe('pre-review hardening', () => {
    const schema = customSchema({ enabled: true, pools: [ATTR_POOL, SKILL_POOL] });
    const base = () => rpgSheetModule.apply(rpgSheetModule.empty(), { applySchema: schema }, { source: 'user' }).state;

    it('ignores AI writes to base attributes while allocation is on, but allows user edits', () => {
        let state = base();
        let res = rpgSheetModule.apply(state, { pc: { attributes: { GRIT: 8 }, hp: 3 } }, { source: 'clerk' });
        expect(res.state.pc.attributes.GRIT).toBe(5);
        expect(res.state.pc.hp).toBe(3);
        expect(res.notes.join(' ')).toMatch(/Ignored AI change to base attributes/);
        res = rpgSheetModule.apply(state, { pc: { attributes: { ...state.pc.attributes, GRIT: 8 } } }, { source: 'user' });
        expect(res.state.pc.attributes.GRIT).toBe(8);

        const off = rpgSheetModule.apply(rpgSheetModule.empty(), { applySchema: customSchema({ enabled: false, pools: [ATTR_POOL] }) }, { source: 'user' }).state;
        expect(rpgSheetModule.apply(off, { pc: { attributes: { GRIT: 8 } } }, { source: 'clerk' }).state.pc.attributes.GRIT).toBe(8);
    });

    it('keeps bought skill ranks when the AI replaces the skill list', () => {
        let state = base();
        state.pc.skills = [{ name: 'Barter', statId: '', bonus: 1 }, { name: 'Athletics', statId: '', bonus: 2 }];
        state = rpgSheetModule.apply(state, { grantPoints: { pool: 'skill', amount: 3 } }, { source: 'user' }).state;
        state = rpgSheetModule.apply(state, { spendPoints: { pool: 'skill', changes: { Barter: 1 } } }, { source: 'user' }).state;
        const next = rpgSheetModule.apply(state, { pc: { skills: [{ name: 'Barter', bonus: 0, description: 'Haggling' }, { name: 'Lockpicking', bonus: 1 }] } }, { source: 'clerk' }).state;
        const barter = next.pc.skills.find(s => s.name === 'Barter');
        expect(barter.bonus).toBe(2);
        expect(barter.description).toBe('Haggling');
        expect(next.pc.skills.map(s => s.name)).toEqual(['Barter', 'Lockpicking']);

        const dropped = rpgSheetModule.apply(state, { pc: { skills: [{ name: 'Lockpicking', bonus: 1 }] } }, { source: 'clerk' }).state;
        expect(dropped.pc.skills.map(s => s.name)).toEqual(['Lockpicking', 'Barter']);
    });

    it('guards party members too', () => {
        let state = rpgSheetModule.apply(base(), { partyAdd: [{ name: 'Rook', attributes: { GRIT: 4, WITS: 4 } }] }, { source: 'user' }).state;
        state = rpgSheetModule.apply(state, { partyUpdate: { key: 'rook', patch: { attributes: { GRIT: 9 }, hp: 5 } } }, { source: 'clerk' }).state;
        expect(state.party.rook.attributes.GRIT).toBe(4);
        expect(state.party.rook.hp).toBe(5);
    });

    it('detects an outdated rules snapshot', async () => {
        const { progressionSnapshotOutdated, unitsWithProgress } = await import('../src/modules/rpg-sheet.js');
        const state = base();
        expect(progressionSnapshotOutdated(state, schema)).toBe(false);
        expect(progressionSnapshotOutdated(state, customSchema({ enabled: true, pools: [{ ...ATTR_POOL, perLevel: '3' }] }))).toBe(true);
        expect(progressionSnapshotOutdated(rpgSheetModule.empty(), schema)).toBe(true);
        expect(progressionSnapshotOutdated(rpgSheetModule.empty(), customSchema({ enabled: false, pools: [] }))).toBe(false);

        expect(unitsWithProgress(state, state.progressionRules)).toEqual([]);
        const withPts = rpgSheetModule.apply(state, { grantPoints: { pool: 'attr', amount: 2 } }, { source: 'user' }).state;
        expect(unitsWithProgress(withPts, withPts.progressionRules)).toEqual([{ key: 'pc', name: 'Hero', unspent: '2 Attribute Points', upgrades: 0 }]);
    });

    it('validates formulas against the system stats', async () => {
        const { validateProgressionFormula, validateProgressionConfig } = await import('../src/core/rulesets/progression.js');
        const ids = ['GRIT', 'WITS'];
        expect(validateProgressionFormula('max(1, 2 + mod.WITS)', ids)).toBe('');
        expect(validateProgressionFormula('level + GRIT / 2', ids)).toBe('');
        expect(validateProgressionFormula('2 + mod.INT', ids)).toMatch(/Unknown name "mod.INT"/);
        expect(validateProgressionFormula('val + 1', ids)).toMatch(/only allowed in cost/);
        expect(validateProgressionFormula('val + 1', ids, { allowVal: true })).toBe('');
        expect(validateProgressionFormula('2 ^ 3', ids)).toMatch(/Unexpected character/);
        expect(validateProgressionFormula('floor((level / 2)', ids)).toMatch(/parentheses/);
        expect(validateProgressionFormula('sqrt(level)', ids)).toMatch(/Unknown function/);
        expect(validateProgressionFormula('', ids, { required: false })).toBe('');
        expect(validateProgressionConfig({ pools: [{ target: 'skills', perLevel: 'x', cost: '1', maxRank: '' }] }, ids)).toEqual({ '0.perLevel': 'Unknown name "x".' });
        for (const id of Object.keys(RULESET_PACKS)) {
            const preset = getProgressionPreset(id);
            expect(validateProgressionConfig(preset, RULESET_PACKS[id].attributes.map(a => a.id))).toEqual({});
        }
    });
});
