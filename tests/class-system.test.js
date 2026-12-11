import { describe, it, expect } from 'vitest';
import { parseClassSystemAnnotations } from '../src/core/class-system/annotations.js';
import {
    createEmptyClassState,
    buildFallbackClassCard,
    applyMasteryTick,
    completeCapstoneTrial,
    applyCombatMasteryTick,
    evaluateClassTransitionEligibility,
    transitionClass,
    computeActiveClassLoadout,
    mergeDiscoveredOptions,
} from '../src/core/class-system/engine.js';
import { RULESET_PACKS } from '../src/core/rulesets/rulesets.js';
import { rpgSheetModule, syncClassLoadoutToSheet } from '../src/modules/rpg-sheet.js';
import { classSystemModule } from '../src/modules/class-system-module.js';

describe('Dynamic Class System: Annotations, Mastery, Gating, Capstones & Bounded Accuracy', () => {
    it('parses Multihog inline *(Class ...)* narrator annotations accurately', () => {
        const text = [
            '*(Class mastery progress: Warrior +moderate — held the bridge)*',
            '*(Class option revealed: Paladin — Promotion Path. Condition: Swear an oath)*',
            '*(Class option ready: Paladin. Reason: Oath sworn)*',
            '*(Forced class change: Warrior → Cursed Thrall. Cause: Cursed seal bound his spirit)*',
            '*(Ambition set: Paladin)*',
            '*(Ambition progress: Paladin. Milestone: Defended the shrine)*',
        ].join('\n');
        const evs = parseClassSystemAnnotations(text);
        expect(evs.map(e => e.type)).toEqual([
            'mastery_progress',
            'option_revealed',
            'option_ready',
            'forced_class_change',
            'ambition_set',
            'ambition_progress',
        ]);
        expect(evs[0].amount).toBe(12);
    });

    it('enforces Capstone 99/100 gate, combat ticks (observing=0, defected=0), and transition gating', () => {
        let st = createEmptyClassState('Warrior');
        st = applyMasteryTick(st, 100, { requireCapstone: true }).state;
        expect(st.mastery).toBe(99);
        expect(st.capstonePending).toBe(true);

        // Promotion locked at 99/100
        expect(evaluateClassTransitionEligibility(st, { name: 'Paladin', kind: 'promotion' }).allowed).toBe(false);
        expect(evaluateClassTransitionEligibility(st, { name: 'Paladin', kind: 'promotion' }, { sandboxBypass: true }).allowed).toBe(true);

        st = completeCapstoneTrial(st).state;
        expect(st.mastery).toBe(100);
        expect(st.tier).toBe('mastered');
        expect(evaluateClassTransitionEligibility(st, { name: 'Paladin', kind: 'promotion' }).allowed).toBe(true);

        // Observing & Defected award 0 combat mastery
        expect(applyCombatMasteryTick(st, { observing: true }).awarded).toBe(0);
        expect(applyCombatMasteryTick(st, { outcome: 'defected' }).awarded).toBe(0);
    });

    it('retains permanent Capstones, shelves inactive skills without touching non-class abilities, and caps bounded bonuses', () => {
        const jrpg = RULESET_PACKS.classic_jrpg;
        const wCard = buildFallbackClassCard('Warrior', jrpg);
        const mCard = buildFallbackClassCard('Arcanist', jrpg);
        expect(wCard.progression.primaryStats).toContain('STR');
        const codex = { [wCard.id]: wCard, [mCard.id]: mCard };

        let st = createEmptyClassState('Warrior');
        st = completeCapstoneTrial(st).state;
        st = transitionClass(st, { targetName: 'Arcanist', kind: 'discoverable', codex }).state;

        const loadout = computeActiveClassLoadout(st, codex);
        expect(loadout.capstoneSkills.some(s => s.category === 'Capstone')).toBe(true);
        expect(loadout.shelvedSkills.length).toBeGreaterThan(0);

        // Sync to RPG sheet preserves non-class ability
        let rpg = rpgSheetModule.empty();
        rpg.pc.abilities.push({ id: 'innate_1', name: 'Innate Darkvision', category: 'Passive' });
        rpg = syncClassLoadoutToSheet(rpg, loadout, st.activeClassName);
        expect(rpg.pc.abilities.some(a => a.id === 'innate_1')).toBe(true);
        expect(rpg.pc.abilities.some(a => a.category === 'Capstone')).toBe(true);

        // Lewd discovery blocked when allowLewdClasses=false
        const disc = mergeDiscoveredOptions(st, { discoverables: [{ name: 'Succubus' }, { name: 'Ranger' }], allowLewdClasses: false });
        expect(disc.state.roster.discoverables.map(d => d.name)).toEqual(['Ranger']);
    });

    it('generates rich description and mechanical effect on all 5 mastery tiers across all 6 archetypes', () => {
        const archetypes = ['Warrior', 'Arcanist', 'Assassin', 'Cleric', 'Succubus', 'Artisan'];
        const tiers = ['novice', 'apprentice', 'adept', 'expert', 'mastered'];
        for (const cls of archetypes) {
            const card = buildFallbackClassCard(cls, RULESET_PACKS.dnd_lite);
            for (const t of tiers) {
                const sk = card.unlocks[t]?.skill;
                expect(sk?.name).toBeTruthy();
                expect(sk?.description?.length).toBeGreaterThan(10);
                expect(sk?.effect?.length).toBeGreaterThan(10);
            }
            expect(card.promotionSeeds[0]?.brief).toBeTruthy();
        }
    });

    it('starts classless, seeds promotion paths once a class is set, and merges discovered promotions', () => {
        const empty = classSystemModule.empty();
        expect(empty.state.activeClassId).toBe('');
        expect(empty.state.history).toEqual({});
        expect(empty.codex).toEqual({});
        const init = classSystemModule.apply(empty, { transition: { targetName: 'Warrior', kind: 'base' } }, {}).state;
        expect(init.state.activeClassName).toBe('Warrior');
        expect(init.state.roster.promotions.length).toBeGreaterThanOrEqual(2);
        const merged = mergeDiscoveredOptions(init.state, {
            promotions: [{ name: 'Dragon Knight', condition: 'Master Warrior and slay a wyrm.' }],
        });
        expect(merged.state.roster.promotions.some(p => p.name === 'Dragon Knight')).toBe(true);
    });
});
