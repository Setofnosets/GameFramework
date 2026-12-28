import { describe, it, expect, vi, beforeEach } from 'vitest';

const st = vi.hoisted(() => ({ tools: new Map(), send: vi.fn() }));
vi.mock('../src/host/st.js', () => ({
    getContext: () => ({ chatId: 'c1', chat: [] }),
    sendDecisionsRequest: st.send,
    sendLlmRequest: vi.fn(),
    name1: 'Kira',
    ToolManager: {
        registerFunctionTool: (t) => st.tools.set(t.name, t),
        unregisterFunctionTool: (n) => st.tools.delete(n),
    },
}));

import { createDefaultConfig } from '../src/core/config/blueprints.js';
import { RULESET_PACKS, getRuleset } from '../src/core/rulesets/rulesets.js';
import { composePromptZones } from '../src/core/prompt/composer.js';
import {
    checkBranchShift, effectiveBonus, listRollableSkills, readDifficulty, resolveSkillCheck, splitChoiceSkill, stripFlatBonus,
} from '../src/core/rulesets/skill-check.js';
import { applyBranchSteeringProbabilities, resolveNarrativeBranchDecision } from '../src/core/decisions/decisions.js';
import { createDecisionsController } from '../src/host/decisions-agent.js';
import { syncNativeTools } from '../src/host/tools.js';
import { createDefaultPc, rpgSheetModule } from '../src/modules/rpg-sheet.js';

const branches = [
    { id: 'win', label: 'Win', tier: 'success', description: 'a' },
    { id: 'mix', label: 'Mix', tier: 'mixed', description: 'b' },
    { id: 'lose', label: 'Lose', tier: 'failure', description: 'c' },
];

function setup({ decisions = false, rpg = true, dice = 'full', lastUser = '' } = {}) {
    const cfg = createDefaultConfig('full_rpg');
    cfg.modules.rpgSheet = rpg;
    cfg.modules.cyoa = true;
    cfg.modules.defeat = false;
    cfg.diceStrictness = dice;
    cfg.decisions.enabled = decisions;
    cfg.decisions.mode = 'direct';
    const pc = createDefaultPc('Kira', '', getRuleset('dnd_lite'));
    pc.attributes.CHA = 18;
    pc.classBonuses.skills.persuasion = 1; // +2 training, +4 CHA, +1 class = +7
    const state = { rpgSheet: { ...rpgSheetModule.empty(), pc } };
    const store = { getState: (k) => state[k], getAllState: () => state };
    const runtime = {
        store,
        getConfig: () => cfg,
        decisions: createDecisionsController({ store, getConfig: () => cfg }),
        getActiveCombat: () => null,
        getActiveLewdCombat: () => null,
        getActiveScripts: () => [],
        getRecentText: () => 'The guard crosses his arms.',
        getLastUserText: () => lastUser,
        getUserName: () => 'Kira',
    };
    syncNativeTools(runtime);
    return { cfg, state, runtime, prompt: () => composePromptZones({ config: cfg, state, modules: { rpgSheet: rpgSheetModule } }) };
}

const roll = (args) => st.tools.get('RollTheDice').action({ who: 'Kira', forAction: 'Persuade the guard', dc: 15, ...args });

beforeEach(() => { st.tools.clear(); st.send.mockReset(); });

describe('Bonus lookup', () => {
    it('finds skills, attributes, saves and untrained ruleset skills', () => {
        const { state, cfg: config } = setup();
        const bonus = (skill, who = 'PC') => resolveSkillCheck({ who, skill, state, config })?.bonus;
        expect(bonus('persuasion')).toBe(7);
        expect(bonus('Persuasion +99')).toBe(7);
        expect(bonus('Charisma')).toBe(4);
        expect(bonus('Will')).toBe(2);
        expect(bonus('Intimidation')).toBe(4); // untrained: CHA only
        expect(bonus('none')).toBeUndefined();
        expect(bonus('Persuasion', 'Town Guard')).toBeUndefined();
    });

    it('counts normal bonuses in full and keeps huge ones rollable', () => {
        expect(effectiveBonus(9, getRuleset('dnd_lite'))).toBe(9);
        expect(effectiveBonus(17, getRuleset('dnd_lite'))).toBe(17);
        expect(effectiveBonus(-3, RULESET_PACKS.classic_jrpg)).toBe(-3);
        expect(effectiveBonus(8, RULESET_PACKS.classic_jrpg)).toBe(8);
        expect(effectiveBonus(60, RULESET_PACKS.classic_jrpg)).toBe(16);
    });

    it('drops only the flat part of a formula', () => {
        expect(stripFlatBonus('1d20+12')).toBe('1d20');
        expect(stripFlatBonus('2d6 - 1 + 1d4')).toBe('2d6+1d4');
        expect(stripFlatBonus('')).toBe('1d20');
    });
});

describe('Dice', () => {
    it('uses the sheet bonus, whatever the narrator typed', async () => {
        setup();
        const out = await roll({ skill: 'Persuasion', formula: '1d20+12' });
        expect(out).toContain('Persuasion +7');
        expect(out).toMatch(/1d20\+7 /);
        expect(await roll({ skill: 'none', formula: '1d20+12' })).toMatch(/1d20 →/);
    });

    it('asks for a skill when none is named, unless the player clicked a tagged choice', async () => {
        setup();
        expect(await roll({})).toContain('Call again with "skill"');
        setup({ lastUser: 'Talk the guard down [Persuasion]' });
        expect(await roll({})).toContain('Persuasion +7');
    });

    it('leaves characters without a sheet to the narrator', async () => {
        setup();
        expect(await roll({ who: 'Town Guard', formula: '1d20+3' })).toMatch(/1d20\+3 /);
    });

    it('raises the target of a percentile roll', async () => {
        setup();
        const out = await st.tools.get('RollTheDiceD100').action({ who: 'Kira', forAction: 'Persuade', skill: 'Persuasion', dc: 40 });
        expect(out).toContain('<= 75');
    });

    it('takes the difficulty from the decisions model, or from the narrator when it fails', async () => {
        setup({ decisions: true });
        st.send.mockResolvedValueOnce({ answers: { difficulty: { type: 'score', score: 3 } } });
        expect(await roll({ skill: 'Persuasion' })).toContain('vs DC 20');
        st.send.mockRejectedValueOnce(new Error('offline'));
        expect(await roll({ skill: 'Persuasion' })).toContain('vs DC 15');
        setup();
        st.send.mockClear();
        await roll({ skill: 'Persuasion' });
        expect(st.send).not.toHaveBeenCalled();
    });
});

describe('Decisions', () => {
    const args = { who: 'Kira', forAction: 'Persuade', skill: 'Persuasion', branches };

    it('asks for difficulty in the same request and hides the numbers it adds itself', async () => {
        setup({ decisions: true });
        st.send.mockResolvedValueOnce({ answers: {
            branch: { type: 'choice', choice: 'mix', probabilities: { win: 1, mix: 1, lose: 1 } },
            difficulty: { type: 'score', score: 1 },
        } });
        const out = await st.tools.get('ResolveNarrativeBranch').action(args);
        expect(out).toContain('Persuasion +7 vs difficulty 10');
        expect(st.send).toHaveBeenCalledTimes(1);
        const sent = st.send.mock.calls[0][0];
        expect(Object.keys(sent.questions)).toEqual(['branch', 'difficulty']);
        expect(sent.state.character.skills).toBeUndefined();
        expect(sent.state.character.attributes).toBeUndefined();
        expect(sent.questions.branch.instructions).toContain('do not count how skilled');
    });

    it('still counts the skill when the request fails', async () => {
        const { runtime } = setup({ decisions: true });
        st.send.mockRejectedValueOnce(new Error('offline'));
        const res = await runtime.decisions.resolveNarrativeBranch(args);
        expect(res.dc).toBe(15);
        expect(res.probabilities.win).toBeGreaterThan(res.probabilities.lose);
    });

    it('tilts even odds exactly as far as the same d20 roll', () => {
        const even = { win: 1 / 3, mix: 1 / 3, lose: 1 / 3 };
        for (const [effective, dc, chance] of [[7, 15, 0.65], [-1, 15, 0.25], [4, 15, 0.5], [30, 5, 0.95]]) {
            const p = applyBranchSteeringProbabilities(even, branches, { bias: checkBranchShift({ effective }, dc) });
            expect(p.win / (p.win + p.lose)).toBeCloseTo(chance, 2);
        }
        const plain = resolveNarrativeBranchDecision({ branches, answer: null, rng: () => 0.5 });
        expect(plain.checkShift).toBe(0);
    });

    it('reads a difficulty between two levels, and nothing from a refusal', () => {
        expect(readDifficulty({ type: 'score', score: 2.4 })).toBe(17);
        expect(readDifficulty({ type: 'refusal', refused: true })).toBeNull();
    });
});

describe('CYOA tags', () => {
    it('offers the player\'s own skills', () => {
        const { dynamicText, staticText } = setup().prompt();
        expect(dynamicText).toContain('Only these skills exist: Athletics, Stealth, Perception, Persuasion');
        expect(staticText).toContain('ends with a skill in [brackets]');
    });

    it.each([
        ['the RPG Sheet is off', { rpg: false }],
        ['nothing can roll', { dice: 'off' }],
    ])('says nothing about skills when %s', (_, opts) => {
        const { dynamicText, staticText } = setup(opts).prompt();
        expect(dynamicText).toContain('<choices>');
        expect(dynamicText + staticText).not.toMatch(/Only these skills exist|\[brackets\]/);
        const tool = st.tools.get('RollTheDice');
        if (tool) expect(tool.parameters.properties.skill).toBeUndefined();
    });

    it('says nothing when the character has no skills, or the card hides them', () => {
        const a = setup();
        a.state.rpgSheet.pc.skills = [];
        expect(a.prompt().dynamicText).not.toContain('Only these skills exist');
        const b = setup();
        b.cfg.rpg.customSchemas = { hid: { ...getRuleset('dnd_lite'), id: 'hid', sections: { ...getRuleset('dnd_lite').sections, skills: false } } };
        b.cfg.rpg.rulesetId = 'hid';
        expect(listRollableSkills({ state: b.state, config: b.cfg })).toEqual([]);
    });

    it('only treats a known skill at the end as a tag', () => {
        const skills = [{ name: 'Persuasion', bonus: 7 }];
        expect(splitChoiceSkill('Talk him down [Persuasion]', skills)).toEqual({ text: 'Talk him down', skill: skills[0] });
        expect(splitChoiceSkill('Talk him down [persuasion +7]', skills).skill).toBe(skills[0]);
        expect(splitChoiceSkill('Wave [Whisper]', skills)).toEqual({ text: 'Wave [Whisper]', skill: null });
        expect(splitChoiceSkill('Talk him down [Persuasion]', []).skill).toBeNull();
    });
});
