import { describe, it, expect } from 'vitest';
import fs from 'node:fs';

import { CHARACTERS } from '../cartridges/aethelis/characters/index.mjs';
import {
    validateCharacters,
    buildScript,
    buildCard,
    buildLorebook,
} from '../cartridges/aethelis/build.mjs';
import {
    buildHostStateSnapshot,
    initializeScriptState,
    runScriptBeforeGenerate,
    runScriptToolCall,
} from '../src/core/scripting/script-engine.js';
import { importScriptJson } from '../src/core/scripting/script-schema.js';
import { resolveHudLayout } from '../src/core/scripting/hud-layout.js';
import { validateCartridge, applyCartridgeSelective } from '../src/core/config/cartridges.js';
import { createDefaultConfig } from '../src/core/config/blueprints.js';
import { normalizeStCard } from '../src/core/entities/card-import.js';
import { indexLoreEntries } from '../src/modules/lorebook-protocol.js';
import { estimateTokens } from '../src/core/prompt/budgeter.js';
import { scriptsModule } from '../src/modules/scripts-module.js';

const rawScript = fs.readFileSync('examples/aethelis.script.json', 'utf8');
const rawCartridge = fs.readFileSync('examples/aethelis.cartridge.json', 'utf8');
const rawCard = fs.readFileSync('examples/aethelis.card.json', 'utf8');
const rawLorebook = fs.readFileSync('examples/aethelis.lorebook.json', 'utf8');
const script = importScriptJson(rawScript).script;

async function start(hostState = null) {
    const res = await initializeScriptState(script, { hostState });
    expect(res.error).toBeNull();
    return res;
}

async function cmd(state, text, hostState = null) {
    const res = await runScriptBeforeGenerate({ script, scriptState: state, userText: text, hostState });
    expect(res.error).toBeNull();
    return res;
}

async function tool(state, action, args = {}, hostState = null) {
    const res = await runScriptToolCall({ script, scriptState: state, action, args, hostState });
    expect(res.error).toBeNull();
    return res;
}

function unresolvedHudPaths(widgets) {
    return widgets.flatMap(w => (w.type === 'repeat'
        ? w.items.flatMap(i => [
            ...(/\{\w+\}/.test(`${i.title}${i.subtitle}`) ? [i.title] : []),
            ...unresolvedHudPaths(i.widgets),
        ])
        : [
            ...(['stat', 'badge', 'meter', 'pills', 'spoiler_list'].includes(w.type) && w.value === undefined ? [w.label] : []),
        ]));
}

describe('Aethelis Build, Validation & Deliverables', () => {
    it('passes graph validation with zero errors and matches built artifacts', () => {
        expect(validateCharacters(CHARACTERS)).toEqual([]);
        expect(`${buildScript(CHARACTERS)}\n`).toBe(rawScript.replace(/\r\n/g, '\n'));
        expect(`${buildCard()}\n`).toBe(rawCard.replace(/\r\n/g, '\n'));
        expect(`${buildLorebook(CHARACTERS)}\n`).toBe(rawLorebook.replace(/\r\n/g, '\n'));
    });

    it('validates cartridge, card, and all 32 standalone lorebook entries', () => {
        const cartCheck = validateCartridge(rawCartridge);
        expect(cartCheck.ok).toBe(true);
        const applied = applyCartridgeSelective(createDefaultConfig('scripted_game'), rawCartridge);
        expect(applied.ok).toBe(true);
        expect(applied.config.rpg.rulesetId).toBe('classic_jrpg');
        expect(applied.config.combat.style).toBe('traditional');
        expect(applied.config.combat.lewdEnabled).toBe(true);
        expect(applied.config.modules.lorebookAgent).toBe(true);
        expect(applied.config.modules.bonds).toBe(false);

        const card = JSON.parse(rawCard);
        expect(card.data.character_book).toBeUndefined();
        expect(card.data.extensions.world).toBe('Aethelis Lorebook');
        expect(card.data.alternate_greetings).toHaveLength(3);
        const normCard = normalizeStCard(card);
        expect(normCard.name).toBe('Aethelis — Realms of Growth');

        const lb = JSON.parse(rawLorebook);
        const indexed = indexLoreEntries(lb.entries, lb.name, true);
        expect(indexed).toHaveLength(32);
    });
});

describe('GameFramework hostState Bridge', () => {
    it('extracts level 0, isFemale, gold, items, location, and presentNames safely', () => {
        const snap = buildHostStateSnapshot({
            world: {
                location: 'The Endless Delve',
                time: 'Day 2, 09:00 AM',
                cast: {
                    vixxy: { name: 'Vixxy', presence: 'present' },
                    yukari: { name: 'Yukari', presence: 'absent' },
                },
            },
            rpgSheet: {
                pc: { name: 'Aria', level: 0, sex: 'Female', gender: 'Woman', species: 'Human', className: 'Mage' },
            },
            economy: {
                currency: { gold: 12500 },
                items: [{ id: 'corrupted_shrine_amulet', name: 'Corrupted Shrine Amulet', qty: 1, equipped: false }],
            },
        });
        expect(snap.player.level).toBe(0);
        expect(snap.player.isFemale).toBe(true);
        expect(snap.gold).toBe(12500);
        expect(snap.items).toHaveLength(1);
        expect(snap.presentNames).toEqual(['Vixxy']);
        expect(snap.location).toBe('The Endless Delve');

        const empty = buildHostStateSnapshot({});
        expect(empty.player.level).toBeNull();
        expect(empty.player.isFemale).toBeNull();
        expect(empty.gold).toBeNull();
    });
});

describe('Aethelis Context Budget & HUD Resolution', () => {
    it('keeps renderMemo tiny (<60 tokens unmet, <350 tokens with 1 active MC) and supports get_chars', async () => {
        let st = await start();
        const proj0 = scriptsModule.projectForPrompt({ states: { [script.id]: st } }, { activeScripts: [script] });
        expect(proj0.fullText).toContain('Met MCs: none yet');
        expect(proj0.fullText).not.toContain('Vixxy');
        expect(estimateTokens(proj0.fullText)).toBeLessThan(60);

        // Meet all 4 MCs, unpin 3 so only Yukari is in scene focus
        for (const id of ['vixxy', 'yukari', 'keros', 'sera']) {
            st = (await tool(st, 'meet', { char: id })).state;
        }
        for (const id of ['vixxy', 'keros', 'sera']) {
            st = (await tool(st, 'focus', { char: id, mode: 'unpin' })).state;
        }
        st = (await cmd(st, 'I greet Yukari at the inn.', { presentNames: ['Yukari'], player: { level: 5, isFemale: true }, gold: 500, items: [] })).state;

        const proj1 = scriptsModule.projectForPrompt({ states: { [script.id]: st } }, { activeScripts: [script] });
        expect(proj1.fullText).toContain('Yukari (Human | Brothel_encounter)');
        expect(proj1.fullText).not.toContain('Vixxy (Lesser Imp');
        expect(estimateTokens(proj1.fullText)).toBeLessThan(350);

        const lookup = await tool(st, 'get_chars', { chars: 'vixxy, keros' });
        expect(lookup.toolResult.ok).toBe(true);
        expect(lookup.toolResult.characters.map(c => c.id)).toEqual(['vixxy', 'keros']);
    });

    it('resolves 3-tab HUD with zero undefined paths and masks unmet MCs as ???', async () => {
        const init = await start();
        const hud0 = resolveHudLayout(script.hudLayout, init.data);
        expect(hud0.tabs.map(t => t.id)).toEqual(['scene', 'roster', 'controls']);
        expect(hud0.tabs.flatMap(t => unresolvedHudPaths(t.widgets))).toEqual([]);
        const rosterTab = hud0.tabs.find(t => t.id === 'roster');
        expect(rosterTab.widgets[0].items.every(i => i.title === '???')).toBe(true);

        const met = (await tool(init, 'meet', { char: 'vixxy' })).state;
        const hud1 = resolveHudLayout(script.hudLayout, met.data);
        expect(hud1.tabs.flatMap(t => unresolvedHudPaths(t.widgets))).toEqual([]);
        const vixxyCard = hud1.tabs.find(t => t.id === 'roster').widgets[0].items.find(i => i.title === 'Vixxy');
        expect(vixxyCard).toBeTruthy();
    });
});

describe('Aethelis State Machines (Vixxy, Yukari, Keros, Sera)', () => {
    it('Vixxy: Level Drain auto-transitions -> Route_lock -> xp_slave [PONR] at Level 0', async () => {
        let st = await start({ player: { level: 10 }, gold: 0, items: [], presentNames: ['Vixxy'] });
        st = (await tool(st, 'meet', { char: 'vixxy' })).state;
        st = (await tool(st, 'set_flag', { char: 'vixxy', flag: 'confronted_vixxy' })).state;
        st = (await tool(st, 'advance_node', { char: 'vixxy', target_node: 'Combat' })).state;
        st = (await tool(st, 'set_flag', { char: 'vixxy', flag: 'combat_defeat' })).state;
        st = (await tool(st, 'advance_node', { char: 'vixxy', target_node: 'Level_drain_route' })).state;

        // Player drained to Lv.1 -> auto Level_drain_loop
        let res = await cmd(st, 'She drains me down to level 1.', { player: { level: 1 }, presentNames: ['Vixxy'] });
        expect(res.state.data.chars.vixxy.node).toBe('Level_drain_loop');

        // Vixxy reaches Lv.50 -> auto Route_lock [RL]
        res = await tool(res.state, 'update_stats', { char: 'vixxy', unique_deltas: { level: 49 } }, { player: { level: 1 } });
        expect(res.state.data.chars.vixxy.node).toBe('Route_lock');
        expect(res.state.data.lock.type).toBe('RL');

        // Collared -> xp_tank -> drained to Lv.0 -> auto xp_slave [PONR]
        st = (await tool(res.state, 'set_flag', { char: 'vixxy', flag: 'player_collared' })).state;
        st = (await tool(st, 'advance_node', { char: 'vixxy', target_node: 'xp_tank' })).state;
        res = await cmd(st, 'My last level slips away.', { player: { level: 0 }, presentNames: ['Vixxy'] });
        expect(res.state.data.chars.vixxy.node).toBe('xp_slave');
        expect(res.state.data.lock.type).toBe('PONR');
    });

    it('Vixxy: Dominance branch auto-advances Training_loop and Demon_maid (Sub > 80 / Power < -80)', async () => {
        let st = await start();
        st = (await tool(st, 'meet', { char: 'vixxy' })).state;
        st = (await tool(st, 'set_flag', { char: 'vixxy', flag: 'confronted_vixxy' })).state;
        st = (await tool(st, 'advance_node', { char: 'vixxy', target_node: 'Combat' })).state;
        st = (await tool(st, 'set_flag', { char: 'vixxy', flag: 'combat_victory' })).state;
        st = (await tool(st, 'advance_node', { char: 'vixxy', target_node: 'Dominance_route' })).state;
        st = (await tool(st, 'set_flag', { char: 'vixxy', flag: 'vixxy_collared' })).state;
        st = (await tool(st, 'advance_node', { char: 'vixxy', target_node: 'Imp_servant' })).state;

        st = (await tool(st, 'update_stats', { char: 'vixxy', counter_deltas: { training_sessions: 1 } })).state;
        expect(st.data.chars.vixxy.node).toBe('Training_loop');

        st = (await tool(st, 'update_stats', { char: 'vixxy', power_delta: -85, unique_deltas: { level: 49 } })).state;
        expect(st.data.chars.vixxy.node).toBe('Demon_maid');
    });

    it('Yukari & Keros: Findom auto-fire, Courtesan_Bride gold gate, and RL-compatible Fox Crossover', async () => {
        // Test Findom auto-fire
        let st1 = await start();
        st1 = (await tool(st1, 'meet', { char: 'yukari' })).state;
        st1 = (await tool(st1, 'update_stats', { char: 'yukari', power_delta: 40, unique_deltas: { gold_spent: 1000 } })).state;
        expect(st1.data.chars.yukari.node).toBe('Findom');

        // Test Keros fox_bride [RL] + Yukari fox_friend crossover while Vixxy stays paused
        let st = await start({ player: { level: 10, isFemale: false }, gold: 10000 });
        st = (await tool(st, 'meet', { char: 'keros' })).state;
        st = (await tool(st, 'meet', { char: 'yukari' })).state;
        st = (await tool(st, 'meet', { char: 'vixxy' })).state;

        st = (await tool(st, 'set_flag', { char: 'keros', flag: 'completed_exorcism_task' })).state;
        st = (await tool(st, 'advance_node', { char: 'keros', target_node: 'Spirit_cleansing' })).state;
        st = (await tool(st, 'update_stats', { char: 'keros', affection_delta: 70, trust_delta: 50 })).state;
        st = (await tool(st, 'set_flag', { char: 'keros', flag: 'caught_relieving_himself' })).state;
        st = (await tool(st, 'advance_node', { char: 'keros', target_node: 'The_offer' })).state;
        st = (await tool(st, 'set_flag', { char: 'keros', flag: 'accepted_fox_tf' })).state;
        const brideRes = await tool(st, 'advance_node', { char: 'keros', target_node: 'fox_bride' }, { player: { isFemale: false } });
        st = brideRes.state;
        expect(st.data.lock).toMatchObject({ type: 'RL', charId: 'keros', nodeId: 'fox_bride' });
        expect(brideRes.toolResult.events.join('\n')).toContain('female Kitsune');

        // Unrelated Vixxy is paused during Keros RL
        st = (await tool(st, 'set_flag', { char: 'vixxy', flag: 'helped_escape_traps' })).state;
        const blockedVixxy = await tool(st, 'advance_node', { char: 'vixxy', target_node: 'Alliance_route' });
        expect(blockedVixxy.toolResult.ok).toBe(false);

        // Yukari fox_friend -> second_bride -> fluffy_bliss -> denmother succeeds during Keros fox_bride RL
        st = (await tool(st, 'update_stats', { char: 'yukari', trust_delta: 60, affection_delta: 50 })).state;
        st = (await tool(st, 'set_flag', { char: 'yukari', flag: 'introduced_to_keros' })).state;
        st = (await tool(st, 'advance_node', { char: 'yukari', target_node: 'fox_friend' })).state;
        st = (await tool(st, 'advance_node', { char: 'yukari', target_node: 'second_bride' })).state;
        st = (await tool(st, 'set_flag', { char: 'yukari', flag: 'yukari_and_user_pregnant' })).state;
        st = (await tool(st, 'advance_node', { char: 'yukari', target_node: 'fluffy_bliss' })).state;
        st = (await tool(st, 'update_stats', { char: 'yukari', counter_deltas: { kits_borne: 5 } })).state;
        expect(st.data.chars.yukari.node).toBe('denmother');
        expect(st.data.chars.keros.node).toBe('denmother');
    });

    it('Keros: global corruption interrupt fires from Spirit_cleansing via Corrupted Shrine Amulet', async () => {
        let st = await start({ player: { level: 5, isFemale: true }, items: [] });
        st = (await tool(st, 'meet', { char: 'keros' })).state;
        st = (await tool(st, 'set_flag', { char: 'keros', flag: 'completed_exorcism_task' })).state;
        st = (await tool(st, 'advance_node', { char: 'keros', target_node: 'Spirit_cleansing' })).state;

        const res = await cmd(st, 'I show him the amulet.', {
            player: { level: 5, isFemale: true },
            items: [{ id: 'corrupted_shrine_amulet', name: 'Corrupted Shrine Amulet', qty: 1 }],
            presentNames: ['Keros'],
        });
        expect(res.state.data.chars.keros.node).toBe('the_claiming');
    });

    it('Sera: Assertive Takeover auto-fire and Transformative/Crossover branch', async () => {
        let st1 = await start();
        st1 = (await tool(st1, 'meet', { char: 'sera' })).state;
        st1 = (await tool(st1, 'update_stats', { char: 'sera', power_delta: 35, unique_deltas: { adaptation: 45 } })).state;
        expect(st1.data.chars.sera.node).toBe('Protective_leash');

        let st2 = await start();
        st2 = (await tool(st2, 'meet', { char: 'sera' })).state;
        st2 = (await tool(st2, 'meet', { char: 'keros' })).state;
        st2 = (await tool(st2, 'update_stats', { char: 'keros', unique_deltas: { corruption: 100 } })).state;
        st2 = (await tool(st2, 'set_flag', { char: 'keros', flag: 'accepted_corruption' })).state;
        st2 = (await tool(st2, 'advance_node', { char: 'keros', target_node: 'corrupted_fox_bride' })).state;

        st2 = (await tool(st2, 'update_stats', { char: 'sera', unique_deltas: { tf_stage: 1 } })).state;
        st2 = (await tool(st2, 'advance_node', { char: 'sera', target_node: 'Cursed_shift' })).state;
        st2 = (await tool(st2, 'update_stats', { char: 'sera', unique_deltas: { tf_stage: 1, adaptation: 55 } })).state;
        expect(st2.data.chars.sera.node).toBe('Embracing_change');
        st2 = (await tool(st2, 'set_flag', { char: 'sera', flag: 'drawn_into_harem' })).state;
        st2 = (await tool(st2, 'advance_node', { char: 'sera', target_node: 'Corrupted_pack' })).state;
        expect(st2.data.chars.sera.node).toBe('Corrupted_pack');
    });
});
