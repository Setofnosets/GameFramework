import { describe, it, expect } from 'vitest';
import { parseClassSystemAnnotations } from '../src/core/class-system/annotations.js';
import {
    createEmptyClassState,
    recordAmbitionHook,
    closeAmbitionHook,
    removeAmbitionHook,
    advanceAmbitionStep,
    applyClassEvent,
    syncPartyCompanionsIntoState,
    applyPartyCombatMasteryTicks,
    applyPartyLevelUpMasteryTicks,
    computeActiveClassLoadout,
    buildFallbackClassCard,
} from '../src/core/class-system/engine.js';
import {
    buildFallbackRaceCard,
    buildFallbackTransformationForm,
    setCharacterRace,
    awakenCharacterBloodline,
    evolveCharacterRace,
    applyForcedRaceChange,
    reclaimCharacterRace,
    setActiveTransformationForm,
    clearActiveTransformationForm,
} from '../src/core/class-system/races.js';
import { buildAmbitionHookLines, buildClassSystemContext } from '../src/core/class-system/prompts.js';
import { createEmptyRegistry, upsertSkillRace, findSkillRace, deleteSkillRace, upsertSkillForm } from '../src/core/rulesets/skill-registry.js';
import { createEncounter, applyTransform, revertTransform } from '../src/core/combat/combat-engine.js';
import { createStateStore } from '../src/core/store/store.js';
import { classSystemModule } from '../src/modules/class-system-module.js';

describe('Feature 2: Ambition Hooks, Checklist Guardrails & Companions', () => {
    it('parses hidden HTML comment hooks, [step-id], [CharName] prefixes, and ignores unrelated comments', () => {
        const text = [
            '<!-- RT_CUSTOM_LIBRARY_START -->',
            '<!-- Ambition hook: Paladin [n1] — Rumor of a sunken chapel north of the ridge -->',
            '<!-- Ambition hook [Lyra]: Paladin [n1] — Found a silver reliquary -->',
            '*(Ambition progress [Lyra]: Paladin [n1]. Milestone: Consecrated the sunken chapel)*',
            '<!-- Ambition hook closed: Paladin [n1] — Chapel consecrated -->',
            '*(Class mastery progress [Lyra]: Cleric +moderate — healed the vanguard)*',
            '*(Class reclaimed: Warrior. Reason: Broke the curse)*',
        ].join('\n');

        const events = parseClassSystemAnnotations(text);
        expect(events).toHaveLength(6);
        expect(events[0]).toMatchObject({ type: 'ambition_hook', className: 'Paladin', stepId: 'n1', targetCharacter: '' });
        expect(events[1]).toMatchObject({ type: 'ambition_hook', targetCharacter: 'Lyra', className: 'Paladin', stepId: 'n1' });
        expect(events[2]).toMatchObject({ type: 'ambition_progress', targetCharacter: 'Lyra', targetName: 'Paladin', stepId: 'n1' });
        expect(events[3]).toMatchObject({ type: 'ambition_hook_closed', className: 'Paladin', stepId: 'n1' });
        expect(events[4]).toMatchObject({ type: 'mastery_progress', targetCharacter: 'Lyra', className: 'Cleric', amount: 12 });
        expect(events[5]).toMatchObject({ type: 'class_reclaimed', className: 'Warrior' });
    });

    it('deduplicates hooks, enforces active caps (3 per step), and auto-resolves hooks on step completion', () => {
        let st = createEmptyClassState('Cleric');
        st.ambition = {
            targetName: 'Paladin',
            targetClassId: 'paladin',
            kind: 'promotion',
            status: 'active',
            hooks: [],
            steps: [
                { id: 'm1', label: 'Reach 100/100 mastery', type: 'mechanical', done: false, hooks: [] },
                { id: 'n1', label: 'Find the sunken chapel', type: 'narrative', done: false, hooks: [] },
                { id: 'n2', label: 'Swear the dawn oath', type: 'narrative', done: false, hooks: [] },
            ],
        };

        // Mechanical step rejected
        const mechRes = recordAmbitionHook(st, 'Train harder', { stepId: 'm1' });
        expect(mechRes.ok).toBe(false);
        expect(mechRes.mechanicalStep).toBe(true);

        // Plant 3 distinct hooks + 1 duplicate + 1 overflow (closes oldest)
        st = recordAmbitionHook(st, 'Old sailor mentioned the sunken chapel ruins', { stepId: 'n1' }).state;
        const dup = recordAmbitionHook(st, 'Old sailor mentioned the sunken chapel ruins near coast', { stepId: 'n1' });
        expect(dup.deduplicated).toBe(true);
        st = dup.state;

        st = recordAmbitionHook(st, 'Map fragment in guild archive shows northern river', { stepId: 'n1' }).state;
        st = recordAmbitionHook(st, 'Pilgrim lantern leads toward flooded crypt', { stepId: 'n1' }).state;
        st = recordAmbitionHook(st, 'Bell tolls beneath the marsh at dusk', { stepId: 'n1' }).state;

        const n1Hooks = st.ambition.steps[1].hooks;
        expect(n1Hooks.filter(h => h.status === 'active')).toHaveLength(3);
        expect(n1Hooks.some(h => h.status === 'closed' && h.closedReason === 'Superseded by newer lead')).toBe(true);

        // Hardened advanceAmbitionStep: reject unmatched when 2+ unmet narrative steps remain
        const unm = advanceAmbitionStep(st, 'Bought some apples at the market');
        expect(unm.ok).toBe(false);
        expect(unm.unmatched).toBe(true);

        // Advance n1 by explicit stepId -> auto-resolves active hooks
        const adv = advanceAmbitionStep(st, 'Discovered the sunken chapel', { stepId: 'n1' });
        expect(adv.ok).toBe(true);
        st = adv.state;
        expect(st.ambition.steps[1].done).toBe(true);
        expect(st.ambition.steps[1].hooks.every(h => h.status !== 'active')).toBe(true);

        // Re-emitting n1 returns alreadyDone without touching n2
        const repeat = advanceAmbitionStep(st, 'Discovered the sunken chapel', { stepId: 'n1' });
        expect(repeat.ok).toBe(false);
        expect(repeat.alreadyDone).toBe(true);
        expect(st.ambition.steps[2].done).toBe(false);

        // Close & remove hook helpers
        st = recordAmbitionHook(st, 'Archbishop awaits at dawn', { stepId: 'n2' }).state;
        const hid = st.ambition.steps[2].hooks[0].id;
        st = closeAmbitionHook(st, hid, { stepId: 'n2', reason: 'Moved on' }).state;
        expect(st.ambition.steps[2].hooks[0].status).toBe('closed');
        st = removeAmbitionHook(st, hid, 'n2').state;
        expect(st.ambition.steps[2].hooks).toHaveLength(0);
    });

    it('renders mechanical-only waiting state in buildAmbitionHookLines', () => {
        const lines = buildAmbitionHookLines({
            targetName: 'Paladin',
            status: 'active',
            steps: [
                { id: 'm1', label: 'Mastery 100/100', type: 'mechanical', done: false },
                { id: 'n1', label: 'Swear the oath', type: 'narrative', done: true },
            ],
        });
        const joined = lines.join('\n');
        expect(joined).toContain('ALL NARRATIVE MILESTONES COMPLETE');
        expect(joined).toContain('Do NOT emit Ambition progress or Ambition hook');
    });

    it('routes companion annotations safely and isolates PC when trackCompanions is false', () => {
        const pcState = createEmptyClassState('Warrior');
        const ev = { type: 'mastery_progress', targetCharacter: 'Lyra', className: 'Cleric', amount: 12, reason: 'Healed' };

        const skipped = applyClassEvent(pcState, ev, { trackCompanions: false, pcName: 'Kaelen' });
        expect(skipped.skippedCompanion).toBe(true);
        expect(skipped.state.mastery).toBe(0);

        const tracked = applyClassEvent(pcState, ev, { trackCompanions: true, pcName: 'Kaelen' });
        expect(tracked.state.mastery).toBe(0);
        expect(tracked.state.companions.lyra.mastery).toBe(12);
        expect(tracked.toasts[0].text).toContain('Lyra — ');

        // Party sync, combat ticks (filtered vs empty vs omitted), and level-up ticks
        let synced = syncPartyCompanionsIntoState(tracked.state, [{ name: 'Lyra', className: 'Cleric', species: 'High Elf' }]);
        expect(synced.companions.lyra.role).toBe('party');

        const zeroTick = applyPartyCombatMasteryTicks(synced, { highestEnemyTier: 'elite', outcome: 'victory', partyNames: [] });
        expect(zeroTick.state.companions.lyra.mastery).toBe(12);

        const combatTick = applyPartyCombatMasteryTicks(synced, { highestEnemyTier: 'elite', outcome: 'victory', partyNames: ['Lyra'] });
        expect(combatTick.state.companions.lyra.mastery).toBe(24);

        const lvlTick = applyPartyLevelUpMasteryTicks(combatTick.state, 2);
        expect(lvlTick.state.companions.lyra.mastery).toBe(39);

        // Departing party moves to benched preserving mastery
        const benched = syncPartyCompanionsIntoState(lvlTick.state, []);
        expect(benched.companions.lyra.role).toBe('benched');
        expect(benched.companions.lyra.mastery).toBe(39);
    });
});

describe('Feature 2: Races, Evolutions, Transformations & Combat Forms', () => {
    it('supports Race Registry CRUD, evolution skill replacement, forced race seal/reclaim, and Additive vs Full-Shift forms', () => {
        let reg = createEmptyRegistry();
        const elf = buildFallbackRaceCard('High Elf');
        const starElf = buildFallbackRaceCard('Star Elf');
        reg = upsertSkillRace(reg, elf);
        reg = upsertSkillRace(reg, starElf);
        expect(findSkillRace(reg, 'High Elf')?.id).toBe('high_elf');

        const aspectForm = buildFallbackTransformationForm('Starlight Aspect', { replaceSkills: false });
        const dragonForm = buildFallbackTransformationForm('True Dragon', { replaceSkills: true });
        reg = upsertSkillForm(reg, aspectForm);
        reg = upsertSkillForm(reg, dragonForm);

        let st = createEmptyClassState('Wizard');
        const codex = { wizard: buildFallbackClassCard('Wizard') };

        st = setCharacterRace(st, 'High Elf', { codexRaces: reg.races }).state;
        st = awakenCharacterBloodline(st, { raceName: 'High Elf' }).state;
        const loadout1 = computeActiveClassLoadout(st, codex, { level: 5, racesEnabled: true, races: reg.races, forms: reg.forms });
        expect(loadout1.racialSkills.length).toBeGreaterThanOrEqual(3); // 2 innate + 1 awakened

        // Additive Aspect keeps class + racial skills and appends form skills
        st = setActiveTransformationForm(st, 'Starlight Aspect', { forms: reg.forms }).state;
        const additiveLoadout = computeActiveClassLoadout(st, codex, { level: 5, racesEnabled: true, races: reg.races, forms: reg.forms });
        expect(additiveLoadout.allSkills.length).toBe(additiveLoadout.activeSkills.length + additiveLoadout.racialSkills.length + additiveLoadout.formSkills.length);

        // Full-Shift shelves normal skills and exposes only form skills
        st = setActiveTransformationForm(st, 'True Dragon', { forms: reg.forms }).state;
        const fullShiftLoadout = computeActiveClassLoadout(st, codex, { level: 5, racesEnabled: true, races: reg.races, forms: reg.forms });
        expect(fullShiftLoadout.allSkills).toEqual(fullShiftLoadout.formSkills);
        st = clearActiveTransformationForm(st).state;

        // Evolution replaces prior racial skills cleanly
        st = evolveCharacterRace(st, { newRace: 'Star Elf', codexRaces: reg.races }).state;
        expect(st.raceId).toBe('star_elf');

        // Forced race change seals prior race; reclaim restores awakened state
        st = awakenCharacterBloodline(st, { raceName: 'Star Elf' }).state;
        st = applyForcedRaceChange(st, { newRace: 'Cursed Thrall', cause: 'Dark ritual' }).state;
        expect(st.raceHistory.star_elf.reclaimLocked).toBe(true);
        expect(st.bloodlineAwakened).toBe(false);

        st = reclaimCharacterRace(st, 'Star Elf', { reason: 'Purified' }).state;
        expect(st.raceId).toBe('star_elf');
        expect(st.bloodlineAwakened).toBe(true);
        expect(st.forcedRaceArc).toBeNull();

        reg = deleteSkillRace(reg, 'high_elf');
        expect(findSkillRace(reg, 'High Elf')).toBeNull();
    });

    it('supports Additive Aspect and Full-Shift applyTransform/revertTransform in combat-engine', () => {
        const board = createEncounter({
            units: [
                { id: 'pc', name: 'Aria', side: 'ally', control: 'player', hp: 30, maxHp: 30, ac: 14, skillIds: ['power_strike'] },
                { id: 'e1', name: 'Goblin', side: 'enemy', control: 'ai', hp: 15, maxHp: 15, ac: 12 },
            ],
        });
        const additive = buildFallbackTransformationForm('Flame Aspect', { replaceSkills: false });
        const shifted = applyTransform(board, 'pc', additive);
        expect(shifted.ok).toBe(true);
        const pcShifted = shifted.board.units.find(u => u.id === 'pc');
        expect(pcShifted.skillIds).toContain('power_strike');
        expect(pcShifted.skillIds.length).toBeGreaterThan(1);

        const reverted = revertTransform(shifted.board, 'pc');
        expect(reverted.ok).toBe(true);
        expect(reverted.board.units.find(u => u.id === 'pc').skillIds).toEqual(['power_strike']);
    });

    it('rolls back hidden hooks, companion progress, and race transitions on swipe change', () => {
        const chat = [{ is_user: false, mes: 'Turn 1', swipe_id: 0, swipes: ['Turn 1', 'Turn 1 Alt'], extra: {} }];
        let meta = {};
        const store = createStateStore({
            adapter: {
                getChat: () => chat,
                getMeta: () => meta,
                saveMeta: () => {},
                applyContext: () => ({
                    config: { classSystem: { trackCompanions: true, racesEnabled: true, raceEvolutionsEnabled: true, transformationsEnabled: true } },
                    pcName: 'Kaelen',
                }),
            },
            modules: { classSystem: classSystemModule },
        });

        store.stamp(chat[0]);
        store.recordEntry(0, {
            module: 'classSystem',
            delta: {
                events: [
                    { type: 'race_set', raceName: 'High Elf' },
                    { type: 'mastery_progress', targetCharacter: 'Lyra', className: 'Cleric', amount: 12 },
                ],
            },
            swipe: 0,
            source: 'inline_annotation',
        });

        expect(store.getState('classSystem').state.raceName).toBe('High Elf');
        expect(store.getState('classSystem').state.companions.lyra.mastery).toBe(12);

        // Switch to swipe 1 -> both race and companion progress roll back cleanly
        chat[0].swipe_id = 1;
        store.invalidateCache();
        expect(store.getState('classSystem').state.raceName).toBe('');
        expect(store.getState('classSystem').state.companions.lyra).toBeUndefined();
    });

    it('injects canonical world races and companion summary into buildClassSystemContext', () => {
        let st = createEmptyClassState('Warrior', { initialRaceName: 'High Elf' });
        st = syncPartyCompanionsIntoState(st, [{ name: 'Lyra', className: 'Cleric', species: 'Human' }]);
        const ctx = buildClassSystemContext({
            classState: st,
            races: { high_elf: buildFallbackRaceCard('High Elf') },
            config: { classSystem: { trackCompanions: true, racesEnabled: true, raceEvolutionsEnabled: true, transformationsEnabled: true } },
        });
        expect(ctx.staticText).toContain('Companion & NPC Class Tracking');
        expect(ctx.staticText).toContain('Race & Species Registry');
        expect(ctx.dynamicText).toContain('Active Race: High Elf');
        expect(ctx.dynamicText).toContain('Party Companion Classes: Lyra');
    });
});
