import { describe, it, expect } from 'vitest';
import { createDefaultConfig } from '../src/core/config/blueprints.js';
import { composePromptZones } from '../src/core/prompt/composer.js';
import { buildClerkMessages } from '../src/modules/clerk-protocol.js';
import { rpgSheetModule } from '../src/modules/rpg-sheet.js';
import { worldModule } from '../src/modules/world.js';
import {
    isAutoPlayerCardOn,
    projectPlayerCard,
    playerCardClerkPart,
    playerCardHasContent,
    playerCardProfile,
} from '../src/modules/player-card.js';
import { isBlockOn } from '../src/core/entities/card-profiles.js';

function liteConfig(extra = {}) {
    const cfg = createDefaultConfig('lite_rp');
    cfg.modules.rpgSheet = false;
    cfg.rpg = { ...(cfg.rpg || {}), ...extra };
    return cfg;
}

function rpgState(pcPatch = {}) {
    const st = rpgSheetModule.empty();
    Object.assign(st.pc, pcPatch);
    return st;
}

describe('automatic narrative player card (RPG Sheet off)', () => {
    it('is on by default only while the RPG Sheet module is off', () => {
        expect(isAutoPlayerCardOn(liteConfig())).toBe(true);
        expect(isAutoPlayerCardOn(liteConfig({ autoPlayerCard: false }))).toBe(false);
        const rpg = createDefaultConfig('full_rpg');
        expect(isAutoPlayerCardOn(rpg)).toBe(false);
    });

    it('uses the narrative profile: no dice, classes, combat or numbers', () => {
        const p = playerCardProfile(liteConfig(), rpgState().pc);
        for (const id of ['identity', 'sections', 'statuses']) expect(isBlockOn(p, id, 'inject')).toBe(true);
        for (const id of ['levelXp', 'classInfo', 'attributes', 'saves', 'skills', 'combatLines', 'spells', 'hitDice', 'vitals']) {
            expect(isBlockOn(p, id, 'inject')).toBe(false);
        }
        // A per-character override can never re-enable RPG blocks on the narrative card.
        const forced = playerCardProfile(liteConfig(), { cardOverrides: { preset: 'full', blocks: { attributes: { show: true, inject: true } } } });
        expect(isBlockOn(forced, 'attributes', 'inject')).toBe(false);
    });

    it('sends nothing for an empty card, so default chats are unchanged', () => {
        const cfg = liteConfig();
        const st = rpgState();
        expect(playerCardHasContent(st.pc, playerCardProfile(cfg, st.pc))).toBe(false);
        expect(projectPlayerCard(st, { config: cfg })).toBeNull();
        const world = worldModule.apply(worldModule.empty(), { location: 'Harbor' }, { seq: 1 }).state;
        const out = composePromptZones({ config: cfg, state: { world, rpgSheet: st }, modules: { world: worldModule } });
        expect(out.dynamicText).not.toContain('Player_Card');
        const clerk = buildClerkMessages({ config: cfg, state: { world, rpgSheet: st } });
        expect(clerk[0].content).not.toContain('"playerCard"');
        expect(clerk[1].content).not.toContain('playerCard');
    });

    it('projects identity, narrative sections, meters and statuses (PC + party)', () => {
        const cfg = liteConfig();
        const st = rpgState({
            name: 'Hero',
            appearance: 'Tall, scarred',
            className: 'Wizard',
            sections: { goals: ['Find my sister'], fears: ['Deep water'] },
            statuses: ['Exhausted'],
            customPools: { stress: { label: 'Stress', cur: 2, max: 6 } },
        });
        st.party.ana = { name: 'Ana', sections: { likes: ['Tea'] } };
        const out = projectPlayerCard(st, { config: cfg, userName: 'Alex' });
        expect(out.fullText).toBe([
            '<Player_Card>',
            'Alex',
            'Identity: Appearance: Tall, scarred',
            'Goals: Find my sister',
            'Fears: Deep water',
            'Meters: Stress 2/6',
            'Status: Exhausted',
            'Companion Ana',
            'Likes: Tea',
            '</Player_Card>',
        ].join('\n'));
        expect(out.fullText).not.toMatch(/HP|Lv\.|Wizard|STR/);

        const world = worldModule.apply(worldModule.empty(), { location: 'Harbor' }, { seq: 1 }).state;
        const composed = composePromptZones({ config: cfg, state: { world, rpgSheet: st }, modules: { world: worldModule, rpgSheet: rpgSheetModule }, userName: 'Alex' });
        expect(composed.dynamicText).toContain('<Player_Card>');
        expect(composed.dynamicText).not.toContain('<RPG_Sheet>');
    });

    it('respects the off switch', () => {
        const cfg = liteConfig({ autoPlayerCard: false });
        expect(projectPlayerCard(rpgState({ sections: { goals: ['x'] } }), { config: cfg })).toBeNull();
        expect(playerCardClerkPart(cfg, rpgState({ sections: { goals: ['x'] } }))).toBeNull();
    });

    it('a renamed vital opted into per character shows under its new name', () => {
        const cfg = liteConfig();
        const st = rpgState({
            willpower: 3, maxWillpower: 10, sections: { goals: ['Survive'] },
            cardOverrides: { blocks: { vitals: { show: true, inject: true, aiUpdate: true } }, vitals: { hp: { on: false }, willpower: { label: 'Sanity' } } },
        });
        const out = projectPlayerCard(st, { config: cfg });
        expect(out.fullText.split('\n')[1]).toBe('Hero: Sanity 3/10');
    });

    it('adds a small playerCard Clerk schema once the card has content', () => {
        const cfg = liteConfig();
        const st = rpgState({ sections: { goals: ['Find my sister'] }, customPools: { stress: { label: 'Stress', cur: 1, max: 6 } } });
        const part = playerCardClerkPart(cfg, st);
        expect(part.schemaText).toContain('"statuses"');
        expect(part.schemaText).toContain('"sections"');
        expect(part.schemaText).toContain('"poolDeltas": [{ "pool": "stress"');
        const msgs = buildClerkMessages({ config: cfg, state: { rpgSheet: st } });
        expect(msgs[0].content).toContain('"playerCard": {');
        expect(msgs[0].content).toContain('playerCard.statuses replaces');
        expect(msgs[0].content).not.toContain('"rpgSheet": {');
        expect(JSON.parse(msgs[1].content.split('\n')[1]).playerCard.meters).toEqual({ stress: '1/6' });
        // 'always' lets the Clerk start an empty card.
        expect(playerCardClerkPart(liteConfig({ autoPlayerCardClerk: 'always' }), rpgState())).not.toBeNull();
        expect(playerCardClerkPart(liteConfig({ autoPlayerCardClerk: 'off' }), st)).toBeNull();
    });

    it('applies Clerk playerCard deltas on the rpgSheet slice (sections merge, meters clamp)', () => {
        const cfg = liteConfig();
        const st = rpgState({ sections: { goals: ['Find my sister'] }, customPools: { stress: { label: 'Stress', cur: 5, max: 6 } } });
        const res = rpgSheetModule.apply(st, {
            playerCard: {
                statuses: [{ name: 'Soaked', duration: 'until dry' }],
                sections: { fears: ['Deep water'], goals: [], likes: '' },
                poolDeltas: [{ pool: 'Stress', delta: 3 }],
            },
        }, { config: cfg, source: 'clerk' });
        expect(res.state.pc.statuses).toEqual([{ name: 'Soaked', duration: 'until dry' }]);
        expect(res.state.pc.sections).toEqual({ goals: ['Find my sister'], fears: ['Deep water'] });
        expect(res.state.pc.customPools.stress.cur).toBe(6);
        // Unknown meters are reported, not created.
        const bad = rpgSheetModule.apply(st, { playerCard: { poolDeltas: [{ pool: 'mana', delta: 1 }] } }, { config: cfg, source: 'clerk' });
        expect(bad.state.pc.customPools.mana).toBeUndefined();
        expect(bad.notes.join(' ')).toMatch(/Unknown resource/);
    });

    it('honours aiUpdate switches of the narrative card for Clerk updates', () => {
        const cfg = liteConfig();
        const st = rpgState({ sections: { goals: ['x'] }, cardOverrides: { blocks: { statuses: { aiUpdate: false } } } });
        const res = rpgSheetModule.apply(st, { playerCard: { statuses: ['Cursed'] } }, { config: cfg, source: 'clerk' });
        expect(res.state.pc.statuses).toEqual([]);
        expect(playerCardClerkPart(cfg, st).schemaText).not.toContain('"statuses"');
        const user = rpgSheetModule.apply(st, { playerCard: { statuses: ['Cursed'] } }, { config: cfg, source: 'user' });
        expect(user.state.pc.statuses).toEqual(['Cursed']);
    });
});

describe('narrative card vitals opt-in', () => {
    it('lets the Clerk move a renamed vital that the player opted into', () => {
        const cfg = liteConfig();
        const st = rpgState({
            willpower: 8, maxWillpower: 10,
            cardOverrides: { blocks: { vitals: { show: true, inject: true, aiUpdate: true } }, vitals: { hp: { on: false }, willpower: { label: 'Sanity' } } },
        });
        const part = playerCardClerkPart(cfg, st);
        expect(part.schemaText).toContain('"willpower": 8');
        expect(part.schemaText).not.toContain('"hp"');
        expect(part.rules.join(' ')).toContain('"Sanity"');
        const res = rpgSheetModule.apply(st, { playerCard: { willpower: 3, hp: 1 } }, { config: cfg, source: 'clerk' });
        expect(res.state.pc.willpower).toBe(3);
        expect(res.state.pc.hp).toBe(25);
    });
});
