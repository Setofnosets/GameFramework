import { describe, it, expect } from 'vitest';
import fs from 'node:fs';

import { buildCartridge, buildScript } from '../cartridges/monstergirl-hunters/build.mjs';
import { buildCard } from '../cartridges/monstergirl-hunters/card.mjs';
import { applyCartridgeSelective, validateCartridge } from '../src/core/config/cartridges.js';
import { createDefaultConfig } from '../src/core/config/blueprints.js';
import { importScriptJson } from '../src/core/scripting/script-schema.js';
import { initializeScriptState, runScriptBeforeGenerate, runScriptToolCall } from '../src/core/scripting/script-engine.js';
import { resolveHudLayout } from '../src/core/scripting/hud-layout.js';
import { scriptsModule } from '../src/modules/scripts-module.js';

const raw = fs.readFileSync('examples/monstergirl-hunters.script.json', 'utf8');
const script = importScriptJson(raw).script;
const data = JSON.parse(fs.readFileSync('cartridges/monstergirl-hunters/data.json', 'utf8'));
const FULL = Object.keys(data.races).filter(r => data.races[r].full);

const start = () => initializeScriptState(script, {});

/** Runs commands in order and returns the last result; any script crash fails the test. */
async function say(state, ...commands) {
    let res = { state };
    for (const text of commands) {
        res = await runScriptBeforeGenerate({ script, scriptState: res.state, userText: text });
        expect(res.error).toBeNull();
    }
    return res;
}

async function tool(state, action, args) {
    const res = await runScriptToolCall({ script, scriptState: state, action, args });
    expect(res.error).toBeNull();
    return res;
}

async function campaign(phase, ...picks) {
    const init = await start();
    const res = await say(init, `!mg setup phase ${phase}`, ...picks.map(p => `!mg setup ${p}`), '!mg setup begin');
    expect(res.state.data.notice).toBe('');
    return res;
}

/** Plenty of everything, so a test can look at one rule at a time. */
const rich = (state, over = {}) => ({ ...state, data: { ...state.data, coin: 5000, supplies: 5000, unrest: 0, seed: 7, ...over } });

/** Sends expeditions, resting between them, until one succeeds. */
async function expeditionUntil(state, race, goal, done) {
    let s = state;
    for (let i = 0; i < 60; i++) {
        s = (await say(s, '!mg endday', `!mg launch ${goal} ${race}`)).state;
        expect(s.data.notice).toBe('');
        if (done(s.data)) return s;
    }
    throw new Error(`${goal} ${race} never succeeded`);
}

const hudOf = (state) => resolveHudLayout(script.hudLayout, state.data);
/** Labels of widgets that point at something the state doesn't have. */
const unresolved = (widgets) => widgets.flatMap(w => (w.type === 'repeat'
    ? w.items.flatMap(i => [...(/\{\w+\}/.test(`${i.title}${i.subtitle}`) ? [i.title] : []), ...unresolved(i.widgets)])
    : [
        ...(['stat', 'badge', 'meter', 'pills', 'spoiler_list'].includes(w.type) && w.value === undefined ? [w.label] : []),
        ...w.buttons.filter(b => /\{\w+\}/.test(b.command)).map(b => b.command),
    ]));

describe('Monstergirl Hunters script', () => {
    it('is built from the current sources', async () => {
        expect(`${await buildScript(data)}\n`).toBe(raw.replace(/\r\n/g, '\n'));
    });

    it('covers all 23 races, 8 of them with every branch', () => {
        expect(Object.keys(data.races)).toHaveLength(23);
        expect(FULL).toEqual(['Harpy', 'Dragonkin', 'Wolfkin', 'Succubus', 'Bunny', 'Elf', 'Fox', 'Bat']);
        for (const race of FULL) {
            for (const branch of ['sub', 'tol', 'asc', 'conq', 'gear']) expect(data.races[race][branch]).toHaveLength(5);
        }
    });

    it('starts with a blank ledger and a HUD whose every value exists', async () => {
        const init = await start();
        expect(init.error).toBeNull();
        expect(init.data).toMatchObject({ started: false, day: 1, laws: {}, girls: [] });
        const hud = hudOf(init);
        expect(hud.tabs.map(t => t.id)).toEqual(['settlement', 'laws', 'roster', 'expeditions', 'temples', 'court', 'armory']);
        expect(hud.tabs.flatMap(t => unresolved(t.widgets))).toEqual([]);
    });

    it('enacts in order and refuses a law whose requirement is missing', async () => {
        let res = await say(await start(), '!mg enact Fox toleration');
        expect(res.state.data.started).toBe(true);
        expect(res.state.data.laws.Fox.tol).toBe(1);
        expect(res.promptInjection).toContain('"Fox Toleration"');

        res = await say(res.state, '!mg enact Fox');
        expect(res.state.data.laws.Fox.tol).toBe(1);
        expect(res.promptInjection).toContain('[COMMAND REFUSED]');
        expect(res.promptInjection).toContain('A Settler Fox');

        res = await say(res.state, '!mg add Fox Tansy', '!mg rank Tansy: Citizen');
        expect(res.promptInjection).toContain('No law allows the rank Citizen');
        res = await say(res.state, '!mg rank Tansy: Settler', '!mg enact Fox');
        expect(res.state.data.laws.Fox.tol).toBe(2);
    });

    it('keeps Toleration and Subjugation apart until a repeal, which has a price', async () => {
        let res = await say(await start(), '!mg enact Wolfkin subjugation', '!mg add Wolfkin Runa', '!mg rank Runa: Slave', '!mg enact wolfkin toleration');
        expect(res.promptInjection).toContain('Repeal it first');
        const before = res.state.data;
        res = await say(res.state, '!mg repeal wolfkin');
        expect(res.state.data).toMatchObject({ laws: {}, coin: before.coin - 40, unrest: before.unrest + 5 });
        expect(res.state.data.girls[0].rank).toBe('Guest');
        res = await say(res.state, '!mg enact wolfkin toleration');
        expect(res.state.data.laws.Wolfkin.tol).toBe(1);
    });

    it('counts treatments and gear toward Subjugation and checks the law\'s own demands', async () => {
        let res = await say(await start(), '!mg enact dragonkin subjugation', '!mg add dragonkin Ossa', '!mg rank Ossa: Slave', '!mg treat Ossa: collared', '!mg enact dragonkin');
        expect(res.promptInjection).toContain('as Maid');
        res = await say(res.state, '!mg class Ossa: Maid', '!mg enact dragonkin');
        expect(res.state.data.laws.Dragonkin.sub).toBe(2);
        res = await say(res.state, '!mg gear Ossa: frost collar', '!mg enact dragonkin');
        expect(res.state.data.laws.Dragonkin.sub).toBe(3);
        expect(res.state.data.view.treatments).toContain('Cut Tail');
    });

    it.each(FULL)('%s can walk both full paths, and each start is consistent', async (race) => {
        const other = race === 'Fox' ? 'Harpy' : 'Fox';
        const asc = (await campaign('hybrid', `race ${race}`, `race2 ${other}`)).state;
        expect(asc.data.laws[race]).toMatchObject({ tol: 5, asc: 3 });
        const conq = (await campaign('hybrid', `race ${other}`, `race2 ${race}`)).state;
        expect(conq.data.laws[race]).toMatchObject({ sub: 5, conq: 3 });

        for (const st of [asc, conq]) {
            expect(hudOf(st).tabs.flatMap(t => unresolved(t.widgets))).toEqual([]);
            expect(st.data.buildings).not.toHaveProperty('undefined');
        }

        // Finish the Ascendancy by play: one story beat per remaining tier at most.
        let s = rich(asc);
        for (const tier of [4, 5]) {
            const lead = s.data.girls.find(g => g.race === race);
            if (race === 'Harpy') s = (await say(s, `!mg class ${lead.name}: Choir Prelate`)).state;
            if (race === 'Wolfkin') s = (await tool(s, 'temple_favor', { temple: 'Asena', delta: 20 })).state;
            if (race === 'Bat') s = (await tool(s, 'temple_favor', { temple: 'Hasumi', delta: 20 })).state;
            if (['Wolfkin', 'Bat'].includes(race)) s = (await tool(s, 'temple_favor', { temple: race === 'Bat' ? 'Hasumi' : 'Asena', delta: 20 })).state;
            const res = await say(s, '!mg endday', `!mg milestone ${race}`, `!mg enact ${race}`);
            expect(res.state.data.laws[race].asc).toBe(tier);
            s = res.state;
        }
        expect(s.data.title).toBe(data.races[race].asc[4].title);

        // Finish the Conquest by expedition: the leader first, then the rest of the homeland.
        let c = await expeditionUntil(rich(conq), race, 'leader', d => d.homelands[race].leader !== 'wild');
        const { leader, breakIn } = data.races[race];
        const steps = [...(breakIn.gear || []).map(x => `!mg gear ${leader}: ${x}`), ...(breakIn.body || []).map(x => `!mg treat ${leader}: ${x}`)];
        if (steps.length) {
            expect(c.data.homelands[race].leader).toBe('captured');
            c = (await say(c, `!mg enact ${race}`)).state;
            expect(c.data.laws[race].conq).toBe(3);
            c = (await say(c, ...steps)).state;
        }
        expect(c.data.homelands[race].leader).toBe('broken');
        c = (await say(c, '!mg endday', `!mg enact ${race}`)).state;
        expect(c.data.laws[race].conq).toBe(4);
        c = await expeditionUntil(c, race, 'conquer', d => d.homelands[race].territories === 5);
        c = (await say(c, '!mg endday', `!mg enact ${race}`)).state;
        expect(c.data.laws[race].conq).toBe(5);
        expect(c.data.homelands[race].resistance).toBe(0);
    }, 30000);

    it('allows one Ascendancy per campaign but any number of Conquests', async () => {
        let s = (await campaign('hybrid', 'race Elf', 'race2 Bat')).state;
        s = JSON.parse(JSON.stringify(s));
        s.data.part = 0;
        s.data.laws.Bunny = { tol: 5, sub: 0, asc: 0, conq: 0 };
        s.data.laws.Fox = { tol: 0, sub: 5, asc: 0, conq: 0 };
        s.data.buildings['Petting Zoo'] = 1;
        let res = await say(s, '!mg enact Bunny ascendancy');
        expect(res.promptInjection).toContain("Elf already holds the realm's only Ascendancy");
        res = await say(res.state, '!mg enact Fox conquest');
        expect(res.state.data.laws).toMatchObject({ Fox: { conq: 1 }, Bat: { conq: 3 } });
        res = await say(res.state, '!mg repeal Fox');
        expect(res.promptInjection).toContain('can no longer be repealed');
    });

    it('marks only the story beat the next law waits for', async () => {
        const { state } = await campaign('ascendancy', 'race Elf');
        let res = await tool(state, 'mark_milestone', { race: 'Elf' });
        expect(res.toolResult).toMatchObject({ ok: false });
        res = await tool(res.state, 'enact_law', { race: 'Elf' });
        expect(res.state.data).toMatchObject({ ascendant: 'Elf', laws: { Elf: { asc: 1 } } });
        res = await tool(res.state, 'enact_law', { race: 'Elf' });
        expect(res.toolResult.error).toContain('Human clergy deferring');
        res = await tool(res.state, 'mark_milestone', { race: 'Elf' });
        res = await tool(res.state, 'enact_law', { race: 'Elf' });
        expect(res.state.data.laws.Elf.asc).toBe(2);
    });

    it('gives races without lorebook laws the two basic branches only', async () => {
        let s = (await campaign('town', 'race Catgirl', 'branch subjugation')).state;
        expect(s.data.laws.Catgirl.sub).toBe(3);
        s = (await tool(s, 'update_girl', { name: s.data.girls[0].name, compliance_delta: 25 })).state;
        const res = await say(s, '!mg enact Catgirl', '!mg enact Catgirl', '!mg enact Catgirl conquest');
        expect(res.state.data.laws.Catgirl.sub).toBe(5);
        expect(res.promptInjection).toContain('Catgirl has no Conquest laws');
    });

    it('refuses impossible setups and starts only once', async () => {
        let res = await say(await start(), '!mg setup phase hybrid', '!mg setup race Fox', '!mg setup begin');
        expect(res.state.data).toMatchObject({ started: false, notice: 'Choose the conquered race too.' });
        res = await say(res.state, '!mg setup race Catgirl', '!mg setup race2 Fox', '!mg setup begin');
        expect(res.state.data.notice).toContain('Ascendancy and Conquest');
        res = await say(res.state, '!mg setup race Elf', '!mg setup begin', '!mg setup phase town');
        expect(res.state.data.notice).toContain('already begun');
        expect(res.promptInjection).toBe('');
    });

    it('leaves the realm untouched when a tool call breaks a rule', async () => {
        const { state } = await campaign('outpost');
        const before = JSON.stringify(state.data);
        for (const [action, args] of [
            ['add_girl', { name: 'Wren', race: 'Harpy', class: 'Songbird' }],
            ['add_girl', { name: 'Wren', race: 'Harpy', gear: 'Nose Hook' }],
            ['add_girl', { name: 'Wren', race: 'Unicorn' }],
            ['update_girl', { name: 'Nobody', rank: 'Noble' }],
            ['build', { name: 'Songtower' }],
            ['launch_expedition', { race: 'Fox', goal: 'conquer' }],
            ['train', { name: 'Nobody' }],
            ['treasury', { coin: -300 }],
            ['population', { race: 'Elf', rank: 'Noble', delta: 5 }],
            ['dance', {}],
        ]) {
            const res = await tool(state, action, args);
            expect(res.toolResult.ok, action).toBe(false);
            expect(JSON.stringify(res.state.data)).toBe(before);
        }
    });

    it('spends the day on big actions and refuses more until it ends', async () => {
        let res = await say(rich(await start()), '!mg enact Fox toleration', '!mg enact Elf toleration', '!mg launch scout Fox');
        expect(res.state.data.part).toBe(4);
        res = await say(res.state, '!mg enact Bat toleration');
        expect(res.promptInjection).toContain('The day is spent');
        expect(res.state.data.laws).not.toHaveProperty('Bat');
        res = await say(res.state, '!mg endday');
        expect(res.state.data).toMatchObject({ day: 2, part: 0 });
        expect(res.promptInjection).toContain('It is now Day 2 (Morning)');
    });

    it('builds for coin over days, and a higher law allows the upgrade', async () => {
        let res = await say(rich((await campaign('town', 'race Harpy', 'branch toleration')).state, { buildings: {} }), '!mg build songtower');
        expect(res.state.data.coin).toBe(4850);
        expect(res.state.data.buildings).toEqual({});
        res = await say(res.state, '!mg build Songtower');
        expect(res.promptInjection).toContain('already under construction');
        res = await say(res.state, '!mg endday 2');
        expect(res.state.data).toMatchObject({ day: 32, buildings: { Songtower: 1 }, works: [] });
        res = await say(res.state, '!mg build Songtower');
        expect(res.promptInjection).toContain("can't be raised beyond level 1");
    });

    it('produces goods under law, sells them, and goes hungry without supplies', async () => {
        let res = await say(rich((await campaign('town', 'race Fox', 'branch subjugation')).state), '!mg endday');
        const { Foxfur } = res.state.data.stock;
        expect(Foxfur).toBeGreaterThan(0);
        const { coin } = res.state.data;
        res = await say(res.state, '!mg sell foxfur');
        expect(res.state.data).toMatchObject({ coin: coin + Foxfur * 10, stock: {} });

        const hungry = await say(rich(res.state, { supplies: 0 }), '!mg endday');
        expect(hungry.state.data.unrest).toBe(5);
        expect(hungry.promptInjection).toContain('SHORTAGE');
    });

    it('charges for gear once and keeps removed pieces in the armory', async () => {
        const town = rich((await campaign('town', 'race Elf', 'branch toleration')).state);
        const { name } = town.data.girls[0];
        let res = await say(town, `!mg gear ${name}: Flaming Bow`);
        expect(res.state.data.coin).toBe(4950);
        res = await say(res.state, `!mg gear ${name}: Flaming Bow`);
        expect(res.state.data.armory).toEqual({ 'Flaming Bow': 1 });
        res = await say(res.state, `!mg gear ${name}: Flaming Bow`);
        expect(res.state.data).toMatchObject({ coin: 4950, armory: {} });
    });

    it('trains a girl once a day and teaches tolerated Foxes their tails up to the legal limit', async () => {
        let res = await say(rich(await start()), '!mg enact Fox toleration', '!mg add Fox Tansy', '!mg train Tansy', '!mg train Tansy');
        expect(res.promptInjection).toContain('already trained');
        expect(res.state.data.girls[0]).toMatchObject({ compliance: 48, tails: 1 });
        const town = rich((await campaign('town', 'race Fox', 'branch toleration')).state);
        const { name } = town.data.girls[0];
        res = await say(town, ...Array(5).fill(['!mg endday', `!mg train ${name}`]).flat());
        expect(res.state.data.girls.find(g => g.name === name).tails).toBe(3);
    });

    it('rolls expeditions from a seed: replaying a turn repeats its outcome', async () => {
        const s = rich((await campaign('town', 'race Wolfkin', 'branch subjugation')).state);
        const runs = await Promise.all([1, 2, 3].map(() => tool(s, 'launch_expedition', { race: 'Wolfkin', goal: 'capture' })));
        expect(new Set(runs.map(x => x.toolResult.result)).size).toBe(1);
        const other = await tool(rich(s, { seed: 99 }), 'launch_expedition', { race: 'Wolfkin', goal: 'capture' });
        expect(other.state.data.seed).not.toBe(runs[0].state.data.seed);
    });

    it('fixes the seed when a campaign begins, so even its first roll repeats', async () => {
        const { state } = await campaign('town', 'race Wolfkin', 'branch subjugation');
        expect(state.data.seed).toBeGreaterThan(0);
        const runs = await Promise.all([1, 2, 3].map(() => tool(rich(state, { seed: state.data.seed, part: 0 }), 'launch_expedition', { race: 'Wolfkin', goal: 'raid' })));
        expect(new Set(runs.map(x => x.toolResult.result)).size).toBe(1);
    });

    it('counts capture laws, scouting and the party in the odds shown', async () => {
        let res = await say(rich((await campaign('town', 'race Wolfkin', 'branch subjugation')).state), '!mg target Fox');
        const chanceOf = (st, goal) => st.data.view.expedition.goals.find(g => g.goal === goal)?.chance;
        const alone = chanceOf(res.state, 'capture');
        expect(chanceOf(res.state, 'conquer')).toBeUndefined();
        res = await say(res.state, `!mg party ${res.state.data.girls[0].name}`);
        expect(chanceOf(res.state, 'capture')).toBeGreaterThan(alone + 10);
        const pills = res.state.data.view.expedition.goals.find(g => g.goal === 'capture').parts;
        expect(pills).toContain('Wolfkin trackers +10');
        const scouted = await expeditionUntil(res.state, 'Fox', 'scout', d => d.homelands.Fox?.intel === 3);
        expect(chanceOf(scouted, 'raid')).toBeGreaterThan(chanceOf(res.state, 'raid'));
    });

    it('brings home a named girl first, and a multi-tailed one during a Fox war', async () => {
        const outpost = rich((await say(await start(), '!mg enact Bunny subjugation')).state);
        const first = await expeditionUntil(outpost, 'Bunny', 'capture', d => d.girls.length > 0);
        expect(first.data.girls[0]).toMatchObject({ race: 'Bunny', rank: 'Captive' });
        const { state } = await campaign('conquest', 'race Fox');
        const war = rich((await say(rich(state), '!mg endday', '!mg milestone Fox', '!mg enact Fox')).state);
        expect(war.data.laws.Fox.conq).toBe(1);
        war.data.girls = war.data.girls.map(g => ({ ...g, tails: 1 }));
        await expeditionUntil(war, 'Fox', 'capture', d => d.girls.some(g => g.tails >= 2));
    });

    const brink = async (race = 'Fox') => (await campaign('ascendancy', `race ${race}`)).state;
    /** A state with exactly one open event of the given kind. */
    const withEvent = (state, key, race = '', over = {}) => rich(state, { events: [{ id: 9, key, race, temple: over.temple || '', due: state.data.day + 2 }], part: 0, ...over });

    it('opens the Ascendancy preset with the Nobles at the door, and signing their law settles it', async () => {
        const res = await campaign('ascendancy', 'race Fox');
        expect(res.state.data.scheming).toEqual({ Fox: 60 });
        expect(res.promptInjection).toContain('A draft for your signature');
        expect(res.promptInjection).toContain('then call only enact_law');
        expect(res.state.data.view.court.nobles[0]).toMatchObject({ race: 'Fox', scheming: 60 });
        const elder = await tool(rich(res.state), 'update_girl', { name: res.state.data.girls[0].name, tails: 5 });
        const signed = await say(elder.state, '!mg enact Fox');
        expect(signed.state.data).toMatchObject({ laws: { Fox: { asc: 1 } }, scheming: { Fox: 20 }, events: [] });
    });

    it('lets the player sign the first Ascendancy law from the start in that preset, for every race', async () => {
        for (const race of FULL) {
            const { state } = await campaign('ascendancy', `race ${race}`);
            expect(state.data.laws[race].asc, race).toBe(0);
            expect((await tool(state, 'enact_law', { race, branch: 'Ascendancy' })).toolResult.ok, race).toBe(true);
        }
    });

    it('lets an ignored event run its course without ever passing a law', async () => {
        let s = withEvent(await brink(), 'ultimatum', 'Fox', { coin: 1000, scheming: { Fox: 100 } });
        s = (await say(s, '!mg endday')).state;
        expect(s.data.events.some(e => e.id === 9)).toBe(true);
        const res = await say(s, '!mg endday');
        expect(res.promptInjection).toContain('Left unanswered: "The Nobles walk out"');
        expect(res.state.data.events.some(e => e.id === 9)).toBe(false);
        expect(res.state.data.scheming.Fox).toBeLessThan(80);
        expect(res.state.data.laws.Fox).toMatchObject({ tol: 5, asc: 0 });
    });

    it('answers events by command or tool, charges their cost and refuses what the player cannot pay', async () => {
        const s = withEvent(await brink(), 'draft', 'Fox');
        const res = await say(s, '!mg answer 9 gifts');
        expect(res.state.data).toMatchObject({ coin: 4760, events: [], scheming: { Fox: 35 } });
        expect(res.promptInjection).toContain('240 coin');
        const viaTool = await tool(s, 'answer_event', { answer: 'Hear them out' });
        expect(viaTool.state.data).toMatchObject({ part: 1, events: [], scheming: { Fox: 45 } });
        const poor = await say(withEvent(s, 'draft', 'Fox', { coin: 10 }), '!mg answer gifts');
        expect(poor.state.data).toMatchObject({ coin: 10 });
        expect(poor.state.data.events).toHaveLength(1);
        expect((await tool(s, 'answer_event', { answer: 'dance' })).toolResult.error).toContain('hear, gifts, refuse');
        expect((await tool(s, 'answer_event', { event: 4, answer: 'gifts' })).toolResult.ok).toBe(false);
    });

    it('can play every answer of every event, and the HUD forecasts each one', async () => {
        const code = fs.readFileSync('cartridges/monstergirl-hunters/events.js', 'utf8');
        const keys = [...code.matchAll(/^    (\w+): \{\n        from: '(\w+)'/gm)].map(m => ({ key: m[1], from: m[2] }));
        expect(keys).toHaveLength(21);
        const hybrid = (await campaign('hybrid', 'race Elf', 'race2 Bat')).state;
        for (const { key, from } of keys) {
            const race = { scheming: 'Elf', resistance: 'Bat' }[from] || { festival: 'Elf', bounty: 'Bat' }[key] || '';
            const s = withEvent(hybrid, key, race, { temple: 'Dianthe' });
            const shown = (await say(s, '!mg view Elf')).state;
            const [event] = shown.data.view.events;
            expect(JSON.stringify(event)).not.toMatch(/undefined|NaN/);
            for (const { answer } of event.answers) {
                for (const seed of [1, 1000000007]) {
                    const res = await tool(rich(s, { seed }), 'answer_event', { event: 9, answer });
                    expect(res.toolResult.ok, `${key} ${answer}`).toBe(true);
                    expect(res.toolResult.result).not.toMatch(/undefined|NaN/);
                }
            }
            const lapsed = await say(s, '!mg endday', '!mg endday');
            expect(lapsed.promptInjection).toContain('Left unanswered');
        }
    }, 30000);

    it('makes a conquered homeland fight back until it is broken', async () => {
        let s = rich((await campaign('conquest', 'race Bat')).state, { part: 0 });
        expect(s.data.view.court.nobles).toEqual([]);
        s = (await say(s, '!mg milestone Bat', '!mg enact Bat')).state;
        const before = s.data.homelands.Bat.resistance;
        const seen = new Set();
        for (let i = 0; i < 25; i++) {
            s = rich((await say(s, '!mg endday')).state, { seed: i + 1 });
            for (const e of s.data.events) if (e.race === 'Bat') seen.add(e.key);
        }
        expect(before).toBe(60);
        expect(seen.size).toBeGreaterThan(2);
    });

    it('ends a long rest early when something happens', async () => {
        const res = await say(rich(await brink(), { events: [], lastEvents: {}, scheming: { Fox: 100 } }), '!mg endday 7');
        expect(res.state.data).toMatchObject({ day: 91, report: [expect.any(String)] });
        expect(res.promptInjection).toContain('(1 of 7 days pass)');
        expect(res.promptInjection).toContain('NEW EVENT');
    });

    it('holds court once a day', async () => {
        const s = rich(await brink(), { part: 0, unrest: 30 });
        let res = await say(s, '!mg court Fox');
        expect(res.state.data).toMatchObject({ part: 1, scheming: { Fox: 45 }, unrest: 30 });
        res = await say(res.state, '!mg court');
        expect(res.promptInjection).toContain('already been held today');
        expect((await say(s, '!mg court')).state.data).toMatchObject({ unrest: 26, scheming: { Fox: 55 } });
    });

    it('takes one offering a day per temple, opens clergy at tier 2 and grants minor blessings', async () => {
        const town = rich((await campaign('town', 'race Elf', 'branch toleration')).state);
        let res = await say(town, '!mg offer Dianthe 100', '!mg offer Dianthe 100');
        expect(res.state.data).toMatchObject({ coin: 4900, temples: { Dianthe: 10 } });
        expect(res.promptInjection).toContain('already received an offering');
        const { name, compliance } = town.data.girls[0];
        const blessed = rich(res.state, { temples: { Dianthe: 40 } });
        res = await say(blessed, `!mg class ${name}: Cleric of Dianthe`, `!mg train ${name}`);
        expect(res.state.data.girls[0]).toMatchObject({ cls: 'Cleric of Dianthe' });
        const plain = (await say(town, `!mg train ${name}`)).state.data.girls[0].compliance;
        expect(res.state.data.girls[0].compliance).toBe(plain + 2);
        expect(plain).toBeGreaterThan(compliance);
        res = await say(res.state, '!mg endday');
        expect(res.state.data.temples.Dianthe).toBeGreaterThanOrEqual(41);
    });

    it('lets the narrator move pressure only where it exists', async () => {
        const s = rich(await brink());
        expect((await tool(s, 'pressure', { meter: 'scheming', race: 'Fox', delta: -50 })).state.data.scheming.Fox).toBe(50);
        expect((await tool(s, 'pressure', { meter: 'scheming', race: 'Elf', delta: 5 })).toolResult.ok).toBe(false);
        expect((await tool(s, 'pressure', { meter: 'mood', race: 'Fox', delta: 5 })).toolResult.ok).toBe(false);
    });

    it('reminds once when the world clock moves on without the ledger', async () => {
        const { state } = await campaign('outpost');
        const turn = (st, worldTime) => runScriptBeforeGenerate({ script, scriptState: st, userText: 'We talk.', worldTime });
        let res = await turn(state, 'Day 1, 9:00 PM');
        expect(res.promptInjection).toBe('');
        res = await turn(res.state, 'Day 2, 8:00 AM');
        expect(res.promptInjection).toContain('[DAY CHECK]');
        expect(res.state.data.day).toBe(1);
        res = await turn(res.state, 'Day 2, 9:00 AM');
        expect(res.promptInjection).toBe('');
    });

    it('keeps a save from the first version working', async () => {
        const { state } = await campaign('hybrid', 'race Elf', 'race2 Bat');
        const old = JSON.parse(JSON.stringify(state));
        for (const key of ['seed', 'stock', 'armory', 'works', 'party', 'report', 'lastExpedition', 'clock', 'view']) delete old.data[key];
        old.data.homelands = { Bat: { territories: 1, leader: 'wild' } };
        old.data.ui = { race: 'Elf' };
        const res = await say(old, '!mg endday', '!mg launch scout Bat');
        expect(res.state.data.notice).toBe('');
        expect(hudOf(res.state).tabs.flatMap(t => unresolved(t.widgets))).toEqual([]);
    });

    it('opens a girl in the roster and offers only what she may have', async () => {
        const town = rich((await campaign('town', 'race Elf', 'branch toleration')).state);
        let res = await say(town, '!mg add Wolfkin Tansy', '!mg open Tansy');
        let [detail] = res.state.data.view.girl;
        expect(detail).toMatchObject({ name: 'Tansy', worn: [], treated: [] });
        expect(detail.classes.map(x => x.item)).toContain('Maid');
        expect(detail.classes.map(x => x.item)).not.toContain('Cleric of Dianthe');
        expect(detail.ownGear).toEqual([]);
        // Every button the tab shows does what it says.
        const buttons = hudOf(res.state).tabs.find(t => t.id === 'roster').widgets.find(w => w.label === 'Open record').items[0].widgets
            .filter(w => w.type === 'repeat').flatMap(w => w.items.flatMap(i => i.widgets));
        expect(buttons.length).toBeGreaterThan(10);
        for (const b of buttons) {
            const after = await say(res.state, b.command);
            expect(after.state.data.notice, b.command).toBe('');
        }
        res = await say(res.state, '!mg rename Tansy: Tansy Reed', '!mg gear Tansy Reed: Flaming Bow');
        [detail] = res.state.data.view.girl;
        expect(detail).toMatchObject({ name: 'Tansy Reed', worn: [{ name: 'Tansy Reed', item: 'Flaming Bow' }] });
        expect((await say(res.state, '!mg remove Tansy Reed')).state.data.view.girl[0].name).toBe(town.data.girls[0].name);
    });

    it('keeps the narrator block short in a crowded realm, with the party always in full', async () => {
        let { state } = await campaign('hybrid', 'race Elf', 'race2 Bat');
        state = rich(state);
        for (const name of data.moreNames.slice(0, 30)) state = (await tool(state, 'add_girl', { name, race: 'Elf' })).state;
        const last = data.moreNames[29];
        const { state: full } = await say(state, `!mg party ${last}`);
        const memo = full.memoBlocks.REALM_LEDGER;
        const text = typeof memo === 'string' ? memo : JSON.stringify(memo);
        expect(text).toContain(`- ${last}: Elf`);
        expect(text).toContain('Also on the roster:');
        expect(text.length).toBeLessThan(4000);
    });

    it('gives a fresh arrival a name without counting her twice', async () => {
        const camp = await campaign('conquest', 'race Bunny');
        const before = camp.state.data.pop.races.Bunny.Captive || 0;
        let state = rich(camp.state);
        for (let i = 0; !Object.keys(state.data.newcomers).length; i++) {
            expect(i).toBeLessThan(40);
            state = (await say(state, '!mg endday', '!mg launch capture Bunny')).state;
        }
        const taken = state.data.newcomers.Bunny.bound;
        const crowd = () => Object.values(state.data.pop.races.Bunny).reduce((x, y) => x + y, 0);
        const total = crowd();
        for (let i = 0; i < taken; i++) state = (await tool(state, 'add_girl', { name: `Fresh ${i}`, race: 'Bunny', rank: 'Captive' })).state;
        expect(crowd()).toBe(total - taken);
        state = (await tool(state, 'add_girl', { name: 'Someone Else', race: 'Bunny', rank: 'Captive' })).state;
        expect(crowd()).toBe(total - taken);
        expect(before).toBeLessThanOrEqual(total);
    });

    it('takes story characters along as escort and says what would work when it refuses', async () => {
        const camp = rich((await campaign('conquest', 'race Bunny')).state);
        const refused = await tool(camp, 'launch_expedition', { race: 'Bunny', goal: 'conquer', party: 'Clover' });
        expect(refused.toolResult.error).toContain('Warren Flush-Outs');
        expect(refused.toolResult.error).toContain('capture');
        const sent = await tool(camp, 'launch_expedition', { race: 'Bunny', goal: 'capture', party: 'Clover, Captain Maera' });
        expect(sent.toolResult.ok).toBe(true);
        expect(sent.toolResult.result).toContain('only along as escort: Captain Maera');
        expect((await tool(camp, 'launch_expedition', { race: 'Slimegirl', goal: 'conquer' })).toolResult.error).toContain('no homeland to conquer');
        expect((await tool(camp, 'build', { name: 'Songtower' })).toolResult.error).toMatch(/needs the law "Songs of Servitude"|needs the law "City of Song"/);
        expect((await tool(camp, 'build', { name: 'Perch' })).toolResult.error).toContain('nothing new to build');
    });

    it('never leaves the realm quiet for long', async () => {
        for (const phase of ['outpost', 'conquest']) {
            let state = rich((await campaign(phase, 'race Bunny')).state);
            let quiet = 0;
            for (let i = 0; i < 60; i++) {
                const seen = state.data.eventCount;
                state = (await say(state, '!mg endday')).state;
                quiet = state.data.eventCount > seen || state.data.events.length ? 0 : quiet + 1;
                expect(quiet).toBeLessThanOrEqual(14);
            }
        }
    });

    it('adds the narrator\'s note to a girl the script has already named', async () => {
        const camp = (await campaign('conquest', 'race Bunny')).state;
        const res = await tool(camp, 'add_girl', { name: 'Clover', race: 'Bunny', rank: 'Guest', note: 'Hums while she works' });
        expect(res.toolResult.ok).toBe(true);
        expect(res.state.data.girls).toHaveLength(camp.data.girls.length);
        expect(res.state.data.girls[0]).toMatchObject({ rank: 'Slave', note: 'Hums while she works' });
    });

    it('cuts a long note at a word', async () => {
        const { state } = await tool((await campaign('outpost')).state, 'add_girl', { name: 'Pip', race: 'Bunny', note: 'lorem '.repeat(60) });
        expect(state.data.girls[0].note).toMatch(/^(lorem )+lorem…$/);
    });

    it('tells the narrator the realm in short, without HUD data', async () => {
        const { state } = await campaign('hybrid', 'race Fox', 'race2 Dragonkin');
        const prompt = scriptsModule.projectForPrompt({ states: { [script.id]: state } }, { activeScripts: [script] }).fullText;
        expect(prompt).toContain('[REALM_LEDGER]');
        expect(prompt).toContain('Fox Toleration 5/5 + Ascendancy 3/5');
        expect(prompt).toContain('Elder Wyrm-Queen wild');
        expect(prompt).not.toContain('"view"');
        expect(prompt.length).toBeLessThan(3000);
    });
});

describe('Monstergirl Hunters cartridge and card', () => {
    const read = (name) => fs.readFileSync(`examples/${name}`, 'utf8').replace(/\r\n/g, '\n');

    it('applies cleanly, carries the same script and keeps overlapping modules off', () => {
        const text = read('monstergirl-hunters.cartridge.json');
        expect(text).toBe(`${buildCartridge(raw)}\n`);
        const cart = JSON.parse(text);
        expect(validateCartridge(cart).ok).toBe(true);
        const { config } = applyCartridgeSelective(createDefaultConfig(), cart);
        expect(config.modules).toMatchObject({ scripting: true, world: true, cyoa: true, economy: false, factions: false, rpgSheet: false, lorebookAgent: false });
        expect(importScriptJson(config.scripts.library[0]).script).toEqual(script);
    });

    it('ships a card without any status footer, bound to the script by name', () => {
        const card = JSON.parse(read('monstergirl-hunters-gm.card.json'));
        expect(card.spec).toBe('chara_card_v3');
        expect(script.boundCharacters).toContain(card.data.name);
        const spoken = [card.data.first_mes, card.data.mes_example, ...card.data.alternate_greetings].join('\n');
        expect(spoken).not.toMatch(/Active Laws:|Location & Day|Settlement & Pressures/);
        expect(JSON.stringify(card)).not.toMatch(/Status_Footer|End every in-character reply/);
        expect(card.data.description).toContain('<Realm_Ledger>');
        expect(card.data.description.trim().endsWith('</GameMaster>')).toBe(true);
        // Every start the greetings name exists in the setup panel.
        const starts = JSON.stringify(script.hudLayout);
        for (const name of ['Fresh Outpost', 'Growing Town', 'Brink of Ascendancy', 'Conquest War-Camp', 'Hybrid Empire']) {
            expect(card.data.alternate_greetings[2]).toContain(name);
            expect(starts).toContain(name);
        }
    });

    it('refuses to build the card from an original it does not recognize', () => {
        const card = JSON.parse(read('monstergirl-hunters-gm.card.json'));
        expect(() => buildCard(card)).toThrow(/Card description/);
    });
});
