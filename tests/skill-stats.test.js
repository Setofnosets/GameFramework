import { describe, it, expect, vi } from 'vitest';

const stMocks = vi.hoisted(() => ({ send: vi.fn() }));
vi.mock('../src/host/st.js', () => ({
    getContext: () => ({ chatId: 'c1', chat: [] }),
    sendDecisionsRequest: stMocks.send,
    sendLlmRequest: vi.fn(),
    name1: 'Kira',
}));

import { RULESET_PACKS, computeDerivedSheetStats, createBlankCustomSchema, getRuleset } from '../src/core/rulesets/rulesets.js';
import { keepSkillStats, skillStatId } from '../src/core/rulesets/skill-stats.js';
import { createDefaultPc, rpgSheetModule } from '../src/modules/rpg-sheet.js';
import { resolveBranchActorSummary } from '../src/core/decisions/decisions.js';
import { createDecisionsController } from '../src/host/decisions-agent.js';
import { createDefaultConfig } from '../src/core/config/blueprints.js';

const dnd = getRuleset('dnd_lite');
const total = (pc, name, schema = dnd) => computeDerivedSheetStats(pc, schema, {}, pc.classBonuses || {}).skills.find(s => s.name === name).total;

describe('Skills use their attribute', () => {
    it('adds Charisma to Persuasion on sheets that never picked an attribute', () => {
        const pc = createDefaultPc('Kira', '', dnd);
        pc.attributes.CHA = 8;
        expect(total(pc, 'Persuasion')).toBe(1);
        pc.attributes.CHA = 18;
        expect(total(pc, 'Persuasion')).toBe(6);
    });

    it('links every default skill of every ruleset to one of its attributes', () => {
        for (const schema of [...Object.values(RULESET_PACKS), createBlankCustomSchema()]) {
            const ids = schema.attributes.map(a => a.id);
            for (const name of schema.skills) expect([schema.id, name, ids.includes(skillStatId({ name }, schema))]).toEqual([schema.id, name, true]);
        }
    });

    it('lets the player pick another attribute, or none', () => {
        expect(skillStatId({ name: 'Intimidation', statId: 'STR' }, dnd)).toBe('STR');
        expect(skillStatId({ name: 'Intimidation', statId: 'none' }, dnd)).toBe('');
        expect(skillStatId({ name: 'Underwater Basketry' }, dnd)).toBe('');
        // An attribute from another ruleset no longer counts.
        expect(skillStatId({ name: 'Persuasion', statId: 'COOL' }, dnd)).toBe('CHA');
    });

    it('keeps the pick when an AI turn resends the list, but lets the player set it back to Auto', () => {
        expect(keepSkillStats([{ name: 'Intimidation', statId: 'STR' }], [{ name: 'intimidation', bonus: 3 }])[0]).toMatchObject({ statId: 'STR', bonus: 3 });
        const st = { ...rpgSheetModule.empty(), pc: { ...createDefaultPc('Kira', '', dnd), skills: [{ name: 'Intimidation', statId: 'STR', bonus: 2 }] } };
        const delta = { pc: { skills: [{ name: 'Intimidation', statId: '', bonus: 2 }] } };
        expect(rpgSheetModule.applyLoadoutToUnit(st, delta, { source: 'clerk' }).state.pc.skills[0].statId).toBe('STR');
        expect(rpgSheetModule.applyLoadoutToUnit(st, delta, { source: 'user' }).state.pc.skills[0].statId).toBe('');
    });
});

describe('Everyone sees the same numbers', () => {
    const pc = createDefaultPc('Kira', '', dnd);
    pc.attributes.CHA = 18;
    pc.classBonuses.skills.persuasion = 1;
    const party = { lyra: { name: 'Lyra', className: 'Bard', hp: 10, maxHp: 10, ac: 12, attributes: { CHA: 16 }, skills: [{ name: 'Performance', bonus: 2 }] } };
    const rpgSheet = { ...rpgSheetModule.empty(), pc, party };
    const config = createDefaultConfig('full_rpg');

    it('gives the decisions model the totals from the sheet', () => {
        expect(resolveBranchActorSummary({ who: 'Kira', state: { rpgSheet }, config }).skills).toContain('Persuasion(+7)');
        expect(rpgSheetModule.projectForPrompt(rpgSheet, { config }).fullText).toContain('Persuasion +7');
    });

    it('gives the narrator the companions\' attributes and skills', () => {
        const line = rpgSheetModule.projectForPrompt(rpgSheet, { config }).fullText.split('\n').find(l => l.startsWith('- Ally Lyra'));
        expect(line).toContain('Attr: CHA 16 (+3)');
        expect(line).not.toContain('STR');
        expect(line).toContain('Skills: Performance +5');
    });
});

describe('A decisions request that fails is not silent', () => {
    it('warns the player and says so in the result', async () => {
        const cfg = createDefaultConfig('full_rpg');
        cfg.decisions.enabled = true;
        cfg.decisions.mode = 'direct';
        const onBranchFallback = vi.fn();
        const decisions = createDecisionsController({ store: { getAllState: () => ({}) }, getConfig: () => cfg, onBranchFallback });
        const branches = [{ label: 'Won', tier: 'success', description: 'a' }, { label: 'Lost', tier: 'failure', description: 'b' }];
        stMocks.send.mockRejectedValueOnce(new Error('503 overloaded'));
        const res = await decisions.resolveNarrativeBranch({ who: 'Kira', forAction: 'Persuade', branches });
        expect(res).toMatchObject({ ok: true, unanswered: true });
        expect(res.formatted).toContain('did not answer');
        expect(onBranchFallback).toHaveBeenCalledWith(expect.objectContaining({ error: '503 overloaded' }));

        stMocks.send.mockResolvedValueOnce({ answers: { branch: { type: 'choice', choice: 'branch_1' } } });
        expect((await decisions.resolveNarrativeBranch({ who: 'Kira', forAction: 'Persuade', branches })).unanswered).toBe(false);
        expect(onBranchFallback).toHaveBeenCalledTimes(1);
    });
});
