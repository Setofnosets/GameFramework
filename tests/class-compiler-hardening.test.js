import { describe, it, expect, vi, beforeEach } from 'vitest';

const llmQueue = [];
const fakeCards = [];
let activeCharacterId = 0;
vi.mock('../src/host/st.js', () => ({
    getContext: () => ({ chatId: 'chat-1', chat: [], characters: fakeCards, characterId: activeCharacterId }),
    sendLlmRequest: vi.fn(async () => {
        const next = llmQueue.shift();
        if (next instanceof Error) throw next;
        return next ?? '';
    }),
    listCharacterCards: () => fakeCards.map(c => ({ ...c, shallow: false })),
    hydrateCharacterCard: vi.fn(async () => null),
    world_names: [],
    loadWorldInfo: vi.fn(async () => null),
}));

import { extractJsonObject, stripReasoning } from '../src/core/prompt/json-extract.js';
import { parseClerkResponse } from '../src/modules/clerk-protocol.js';
import {
    validateCompiledRaceCard,
    validateCompiledFormCard,
    validateRaceDiscoveryOutput,
    coerceCompilerSkill,
    buildRaceDraft,
    raceCardStatus,
    collectRaceSeeds,
    pickDraftsToCompile,
    buildFallbackRaceCard,
} from '../src/core/class-system/races.js';
import { buildCampaignGrounding, formatCharacterCardsForCompiler, distinctiveTokens } from '../src/core/class-system/grounding.js';
import { scoreLorebookEntries } from '../src/core/class-system/prompts.js';
import { compileRaceCard, discoverRaceOptions } from '../src/host/class-compiler.js';
import { buildCompilerGrounding } from '../src/host/class-grounding.js';
import { createRaceDraftRunner } from '../src/host/race-drafts.js';
import { upsertSkillRace } from '../src/core/rulesets/skill-registry.js';

const schema = { skills: ['Athletics', 'Perception', 'Stealth'], saves: ['fortitude', 'reflex'] };

beforeEach(() => {
    llmQueue.length = 0;
    fakeCards.length = 0;
    activeCharacterId = 0;
    vi.spyOn(console, 'warn').mockImplementation(() => {});
});

describe('extractJsonObject', () => {
    it('ignores braces inside <think> reasoning', () => {
        const raw = '<think>Maybe {"name": "wrong"} or { not json }</think>\n{"name": "Ashborn", "brief": "Fire-touched"}';
        expect(extractJsonObject(raw).value).toEqual({ name: 'Ashborn', brief: 'Fire-touched' });
    });

    it('handles a dangling </think> whose opening tag was stripped', () => {
        expect(stripReasoning('thinking about {x}</think>{"a":1}')).toBe('{"a":1}');
        expect(extractJsonObject('thinking about {x}</think>{"a":1}').value).toEqual({ a: 1 });
    });

    it('tries every fenced block and skips arrays/invalid ones', () => {
        const raw = 'Example:\n```json\n[1,2]\n```\nAnswer:\n```json\n{"ok": true,}\n```';
        expect(extractJsonObject(raw).value).toEqual({ ok: true });
    });

    it('scans balanced objects in prose, string-aware', () => {
        const raw = 'Here you go: {"text": "a } brace", "n": 2} — hope that helps!';
        expect(extractJsonObject(raw).value).toEqual({ text: 'a } brace', n: 2 });
    });

    it('prefers an object the caller accepts', () => {
        const raw = '{"note": "draft"}\n{"cast": ["Claire"]}';
        expect(extractJsonObject(raw, { accept: o => Array.isArray(o.cast) }).value).toEqual({ cast: ['Claire'] });
    });

    it('reports an error when nothing parses', () => {
        const res = extractJsonObject('no json here');
        expect(res.value).toBeNull();
        expect(res.error).toMatch(/No JSON|Invalid JSON/);
    });

    it('parseClerkResponse now survives reasoning blocks', () => {
        const res = parseClerkResponse('<think>{"bad": </think>{"summary": "ok", "npcs": []}');
        expect(res.ok).toBe(true);
        expect(res.summary).toBe('ok');
    });
});

describe('tolerant race/form validators', () => {
    it('unwraps a wrapped race card and maps alternative names', () => {
        const res = validateCompiledRaceCard({
            raceCard: {
                name: 'Ashborn',
                description: 'Children of the cinder wastes.',
                racialTraits: 'Heat-hardened; ember-sighted',
                racialSkills: ['Ember Sight: see heat in darkness', { title: 'Cinder Skin', desc: 'Resists fire', mechanics: 'Halve fire damage', kind: 'Passive' }],
                bloodlineAwakening: { level: 6, trigger: 'Survive a firestorm', name: 'Phoenix Flare', effect: 'Burst of flame', category: 'Active' },
                racialBonus: 'Perception +1',
                evolutions: ['Cinderlord'],
            },
        }, { raceName: 'Ashborn', schema });
        expect(res.ok).toBe(true);
        const card = res.raceCard;
        expect(card.brief).toBe('Children of the cinder wastes.');
        expect(card.traits.summary).toContain('Heat-hardened');
        expect(card.innateSkills.map(s => s.name)).toEqual(['Ember Sight', 'Cinder Skin']);
        expect(card.innateSkills[1].effect).toBe('Halve fire damage');
        expect(card.awakened.minLevel).toBe(6);
        expect(card.awakened.awakeningTrigger).toBe('Survive a firestorm');
        expect(card.awakened.skill.name).toBe('Phoenix Flare');
        expect(card.bonus).toEqual({ type: 'skill', target: 'Perception', value: 1 });
        expect(card.evolutionSeeds[0].name).toBe('Cinderlord');
        expect(card.source).toBe('compiler');
    });

    it('clamps any bonus to +1 and warns when skills are missing', () => {
        const res = validateCompiledRaceCard({ name: 'Gloomkin', brief: 'Cave dwellers', bonus: { target: 'Stealth', value: 5 } }, { raceName: 'Gloomkin', schema });
        expect(res.ok).toBe(true);
        expect(res.raceCard.bonus.value).toBe(1);
        expect(res.warnings.join(' ')).toMatch(/innate skills/);
    });

    it('rejects a reply with no usable content', () => {
        expect(validateCompiledRaceCard({ foo: 'bar' }, { raceName: 'X', schema }).ok).toBe(false);
        expect(validateCompiledRaceCard('nope', { raceName: 'X', schema }).ok).toBe(false);
    });

    it('validates forms with aliases and mode words', () => {
        const res = validateCompiledFormCard({ form: { name: 'Wyrm Shape', mode: 'full shift', abilities: [{ name: 'Tail Sweep', effect: 'Knock prone' }], description: 'Draconic body' } }, { formName: 'Wyrm Shape' });
        expect(res.ok).toBe(true);
        expect(res.form.replaceSkills).toBe(true);
        expect(res.form.skills[0].name).toBe('Tail Sweep');
    });

    it('validates discovery replies and filters lewd names when not allowed', () => {
        const res = validateRaceDiscoveryOutput({ discoveries: { racialEvolutions: [{ title: 'Ember Lord', requirement: 'Master fire' }], forms: ['Succubus Aspect', 'Ash Cloak'] } });
        expect(res.ok).toBe(true);
        expect(res.evolutions[0]).toMatchObject({ name: 'Ember Lord', condition: 'Master fire' });
        expect(res.transformations.map(t => t.name)).toEqual(['Ash Cloak']);
        expect(validateRaceDiscoveryOutput({}).ok).toBe(false);
    });

    it('coerces skills from strings and nested objects', () => {
        expect(coerceCompilerSkill('Night Vision: see in the dark', { defaultPassive: true })).toMatchObject({ name: 'Night Vision', passive: true, category: 'Passive' });
        expect(coerceCompilerSkill({ skill: { name: 'Roar', category: 'Bonus Action' } })).toMatchObject({ name: 'Roar', category: 'Active' });
        expect(coerceCompilerSkill({})).toBeNull();
    });
});

describe('compilers report why they fell back', () => {
    it('retries once on an unreadable reply, then succeeds', async () => {
        llmQueue.push('I cannot comply in JSON, sorry.', '<think>ok</think>```json\n{"name":"Ashborn","brief":"Fire folk","innateSkills":["Ember Sight"]}\n```');
        const res = await compileRaceCard({ raceName: 'Ashborn', schema, force: true });
        expect(res.fallback).toBe(false);
        expect(res.raceCard.innateSkills[0].name).toBe('Ember Sight');
    });

    it('returns the placeholder with a reason after two bad replies', async () => {
        llmQueue.push('nope', 'still nope');
        const res = await compileRaceCard({ raceName: 'Ashborn', schema, force: true });
        expect(res.fallback).toBe(true);
        expect(res.raceCard.source).toBe('fallback');
        expect(res.reason).toMatch(/unreadable reply/);
    });

    it('does not retry a failed request', async () => {
        llmQueue.push(new Error('401 Unauthorized'), '{"name":"Ashborn","brief":"x"}');
        const res = await compileRaceCard({ raceName: 'Ashborn', schema, force: true });
        expect(res.fallback).toBe(true);
        expect(res.reason).toMatch(/request failed: 401/);
        expect(llmQueue.length).toBe(1);
    });

    it('passes grounding into the prompt', async () => {
        const { sendLlmRequest } = await import('../src/host/st.js');
        llmQueue.push('{"name":"Ashborn","brief":"x","innateSkills":["A"]}');
        await compileRaceCard({ raceName: 'Ashborn', schema, force: true, grounding: '## CAMPAIGN RECORDS\nKira is Ashborn.' });
        const msgs = sendLlmRequest.mock.calls.at(-1)[0].messages;
        expect(msgs.at(-1).content).toContain('Kira is Ashborn.');
    });

    it('discovery falls back offline with a reason', async () => {
        llmQueue.push('{"unrelated": true}', '{"still": "unrelated"}');
        const res = await discoverRaceOptions({ raceName: 'Ashborn' });
        expect(res.source).toBe('offline');
        expect(res.reason).toMatch(/no evolutions/);
        expect(res.evolutions.length).toBeGreaterThan(0);
    });
});

describe('draft-first races', () => {
    it('builds an uncompiled draft with owners and no skills', () => {
        const d = buildRaceDraft('Ashborn', { owners: [{ name: 'Kira' }] });
        expect(d.compiled).toBe(false);
        expect(d.innateSkills).toEqual([]);
        expect(d.owners).toEqual([{ type: 'character', name: 'Kira' }]);
        expect(raceCardStatus(d)).toBe('draft');
        expect(raceCardStatus(buildFallbackRaceCard('Ashborn', schema))).toBe('placeholder');
        expect(raceCardStatus(null)).toBe('missing');
    });

    it('a draft never overwrites a compiled card', () => {
        let reg = upsertSkillRace({}, { name: 'Ashborn', brief: 'real', compiled: true, source: 'compiler' });
        reg = upsertSkillRace(reg, buildRaceDraft('Ashborn', { owners: [{ name: 'Kira' }] }), { force: false });
        expect(reg.races.ashborn.brief).toBe('real');
        expect(reg.races.ashborn.owners.map(o => o.name)).toContain('Kira');
    });

    it('collects the PC species and companion species as races in use', () => {
        const seeds = collectRaceSeeds({
            classState: { raceName: '', companions: { c1: { name: 'Bram', raceName: 'Dwarf' } } },
            rpgState: { pc: { name: 'Kira', species: 'Ashborn' }, party: { p1: { name: 'Bram', species: 'Dwarf' }, p2: { name: 'Lia', species: 'Sylph' } } },
            trackCompanions: true,
        });
        expect(seeds.pcSpecies).toBe('Ashborn');
        expect(seeds.companionSync).toHaveLength(2);
        expect(seeds.inUse.map(r => r.name).sort()).toEqual(['Ashborn', 'Dwarf', 'Sylph']);
        expect(seeds.inUse.find(r => r.name === 'Ashborn').owners[0].name).toBe('Kira');
    });

    it('does not override a race the PC already has', () => {
        const seeds = collectRaceSeeds({ classState: { raceName: 'Elf' }, rpgState: { pc: { species: 'Ashborn' } } });
        expect(seeds.pcSpecies).toBe('');
        expect(seeds.inUse.map(r => r.name)).toEqual(['Elf']);
    });

    it('picks untried, unlocked drafts oldest first', () => {
        const races = {
            a: { ...buildRaceDraft('A'), updatedAt: 2 },
            b: { ...buildRaceDraft('B'), updatedAt: 1 },
            c: { ...buildRaceDraft('C'), locked: true },
            d: { name: 'D', id: 'd', compiled: true, source: 'compiler' },
        };
        expect(pickDraftsToCompile(races, new Set(['a'])).map(r => r.name)).toEqual(['B']);
    });

    it('the runner seeds from sheet species and compiles the draft once', async () => {
        const state = {
            classSystem: { state: { raceName: '', companions: {} }, codex: {} },
            rpgSheet: { pc: { name: 'Kira', species: 'Ashborn' } },
            skills: { races: {} },
        };
        const edits = [];
        const store = {
            getState: (k) => state[k],
            recordUserEdit: (mod, { delta }) => {
                edits.push({ mod, delta });
                if (delta.raceAction?.type === 'setRace') state.classSystem.state.raceName = delta.raceAction.raceName;
                if (delta.upsertRace) state.skills = upsertSkillRace(state.skills, delta.upsertRace, { force: delta.force ?? true });
            },
        };
        const compileRace = vi.fn(async (name) => ({ raceCard: { ...buildFallbackRaceCard(name, schema), source: 'compiler', brief: 'Compiled!' }, fallback: false }));
        const runner = createRaceDraftRunner({
            store,
            getConfig: () => ({ modules: { classSystem: true }, classSystem: { racesEnabled: true } }),
            getRuntime: () => ({ compileRaceCard: compileRace, syncClassToRpgSheet: () => {} }),
        });
        await runner.run();
        expect(state.classSystem.state.raceName).toBe('Ashborn');
        expect(compileRace).toHaveBeenCalledTimes(1);
        expect(state.skills.races.ashborn.brief).toBe('Compiled!');
        expect(state.skills.races.ashborn.owners.map(o => o.name)).toContain('Kira');
        await runner.run();
        expect(compileRace).toHaveBeenCalledTimes(1);
    });

    it('the runner records why a draft compile fell back', async () => {
        const state = {
            classSystem: { state: { raceName: 'Ashborn', companions: {} } },
            rpgSheet: { pc: { name: 'Kira' } },
            skills: { races: {} },
        };
        const store = {
            getState: (k) => state[k],
            recordUserEdit: (mod, { delta }) => { if (delta.upsertRace) state.skills = upsertSkillRace(state.skills, delta.upsertRace, { force: delta.force ?? true }); },
        };
        const runner = createRaceDraftRunner({
            store,
            getConfig: () => ({ modules: { classSystem: true }, classSystem: { racesEnabled: true } }),
            getRuntime: () => ({ compileRaceCard: async (n) => ({ raceCard: buildFallbackRaceCard(n, schema), fallback: true, reason: 'request failed: timeout' }) }),
        });
        await runner.run();
        expect(raceCardStatus(state.skills.races.ashborn)).toBe('placeholder');
        expect(runner.reasonFor('ashborn')).toBe('request failed: timeout');
    });

    it('the runner does nothing while races are disabled', async () => {
        const store = { getState: () => ({}), recordUserEdit: vi.fn() };
        const runner = createRaceDraftRunner({ store, getConfig: () => ({ modules: { classSystem: true }, classSystem: { racesEnabled: false } }), getRuntime: () => ({}) });
        await runner.run();
        expect(store.recordUserEdit).not.toHaveBeenCalled();
    });
});

describe('campaign grounding', () => {
    const rpgState = {
        pc: { name: 'Kira', species: 'Ashborn', bio: 'Raised in the cinder wastes.' },
        party: { p1: { name: 'Bram', species: 'Dwarf', bio: 'A miner.' } },
    };
    const npcRecords = {
        vex: { name: 'Vex', species: 'Ashborn', role: 'Smith', appearance: 'Ember-veined skin' },
        lia: { name: 'Lia', species: 'Sylph', background: 'Wind spirit from the high peaks.' },
        ghost: { name: 'Ghost', species: 'Ashborn', injection: 'off' },
        bloody: { name: 'Mara', species: 'Human', background: 'Covered in blood after the war.' },
    };

    it('includes the PC and NPCs of the target race, not unrelated species', () => {
        const g = buildCampaignGrounding({ targetName: 'Ashborn', rpgState, npcRecords });
        expect(g.text).toContain('Kira');
        expect(g.text).toContain('Ember-veined skin');
        expect(g.text).not.toContain('Sylph');
        expect(g.text).not.toContain('Bram');
        expect(g.text).not.toContain('Ghost'); // NPC switched Off
        expect(g.sources).toEqual(['Player Character: Kira', 'NPC: Vex']);
    });

    it('does not match on generic words like "blood"', () => {
        expect(distinctiveTokens('Blood Elf')).toEqual([]);
        const g = buildCampaignGrounding({ targetName: 'Blood Elf', rpgState, npcRecords });
        expect(g.text).toBe('');
    });

    it('always includes named owners', () => {
        const g = buildCampaignGrounding({ targetName: 'Stoneborn', ownerNames: ['Bram'], rpgState, npcRecords });
        expect(g.sources).toEqual(['Party Member: Bram']);
    });

    it('respects the character budget', () => {
        const big = { pc: { name: 'Kira', species: 'Ashborn', bio: 'x'.repeat(5000) } };
        const g = buildCampaignGrounding({ targetName: 'Ashborn', rpgState: big, maxChars: 800 });
        expect(g.text.length).toBeLessThanOrEqual(800);
    });

    it('formats character cards within budget', () => {
        const fmt = formatCharacterCardsForCompiler([{ name: 'Claire', description: 'COO of Clarity Inc.' }, { name: 'Empty' }]);
        expect(fmt.used).toEqual(['Claire']);
        expect(fmt.text).toContain('COO of Clarity Inc.');
    });

    it('host grounding uses the active card when no cards are selected, only when enabled', async () => {
        fakeCards.push({ name: 'Claire', avatar: 'claire.png', description: 'COO of Clarity Inc.' }, { name: 'Other', avatar: 'other.png', description: 'Elsewhere' });
        const store = { getState: (k) => ({ rpgSheet: rpgState, npcs: { records: npcRecords } }[k]) };
        const off = await buildCompilerGrounding({ store, cfg: { classSystem: {} }, targetName: 'Ashborn' });
        expect(off.text).not.toContain('Clarity');
        const on = await buildCompilerGrounding({ store, cfg: { classSystem: { injectCharacterCards: true } }, targetName: 'Ashborn' });
        expect(on.text).toContain('Clarity');
        expect(on.text).not.toContain('Elsewhere');
        expect(on.sources).toContain('Card: Claire');
        const picked = await buildCompilerGrounding({ store, cfg: { classSystem: { injectCharacterCards: true, characterCardFilter: ['other.png'], campaignRecords: false } }, targetName: 'Ashborn' });
        expect(picked.text).toContain('Elsewhere');
        expect(picked.text).not.toContain('Kira');
    });
});

describe('strict lorebook scoring for race compiles', () => {
    const entries = [
        { title: 'eldoria', keys: ['eldoria'], content: 'Seraphina guards the forest glade.' },
        { title: 'Gene Vaults', keys: ['vault'], content: 'Clinics that splice angel genes into humans.' },
        { title: 'General Store', keys: [], content: 'Sells general goods.' },
    ];

    it('drops entries that do not mention the race or its distinctive words', () => {
        const text = scoreLorebookEntries(entries, ['Angel-Gene Human'], 4000, { strict: true });
        expect(text).toContain('Gene Vaults');
        expect(text).not.toContain('Seraphina');
        expect(text).not.toContain('General Store'); // "gene" is not a whole word in "general"
    });

    it('keeps the old broad behaviour when not strict', () => {
        const text = scoreLorebookEntries(entries, ['Angel-Gene Human'], 4000);
        expect(text).toContain('Seraphina');
    });

    it('returns nothing when no entry matches', () => {
        expect(scoreLorebookEntries(entries, ['Blood Elf'], 4000, { strict: true })).toBe('');
    });
});

