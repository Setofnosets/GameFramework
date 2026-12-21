/**
 * Store module wrapping the Compile-Once Campaign Skill, Form & Passive Registry (v2),
 * Custom Classes, and Active Ruleset Pack.
 * Pure JS — zero DOM/SillyTavern dependencies.
 */

import { deepClone } from '../core/store/json-patch.js';
import {
    createEmptyRegistry,
    registerSkill,
    normalizeSkillEntry,
    normalizeSkillForm,
    normalizeSkillRace,
    upsertSkillRace,
    deleteSkillRace,
    upsertSkillForm,
    registerFormSkills,
    clearResolvedRecipes,
    collectSkillsFromSheetAndCodex,
    slugifySkill,
} from '../core/rulesets/skill-registry.js';
import { STARTER_CLASSES } from '../core/rulesets/classes.js';
import { normalizeCustomRuleset } from '../core/rulesets/rulesets.js';

export const skillsModule = {
    id: 'skills',
    label: 'Classes & Skill Registry',

    empty() {
        const base = createEmptyRegistry();
        return {
            ...base,
            classes: deepClone(STARTER_CLASSES),
            customRulesets: {},
        };
    },

    apply(prevState, delta) {
        let state = deepClone(prevState || this.empty());
        state.skills = state.skills || {};
        state.forms = state.forms || {};
        state.races = state.races || {};
        state.classes = state.classes || {};
        state.customRulesets = state.customRulesets || {};

        const applied = [];
        const notes = [];
        if (!delta || typeof delta !== 'object') return { state, applied, notes };

        if (delta.clearRegistry) {
            const fresh = this.empty();
            fresh.customRulesets = state.customRulesets;
            return { state: fresh, applied: ['Reset campaign skill registry'], notes };
        }

        if (delta.clearResolvedRecipes) {
            state = clearResolvedRecipes(state);
            applied.push('Cleared unlocked resolved recipes');
        }

        if (Array.isArray(delta.registerSkills)) {
            for (const s of delta.registerSkills) {
                state = registerSkill(state, s, { force: Boolean(delta.force) });
                applied.push(`Skill: ${s.name}`);
            }
        }

        if (delta.upsertSkill && delta.upsertSkill.name) {
            state = registerSkill(state, delta.upsertSkill, { force: Boolean(delta.force ?? true) });
            applied.push(`Saved skill: ${delta.upsertSkill.name}`);
        }

        if (delta.deleteSkillId && state.skills[delta.deleteSkillId]) {
            const name = state.skills[delta.deleteSkillId].name;
            delete state.skills[delta.deleteSkillId];
            applied.push(`Deleted skill: ${name}`);
        }

        if (delta.toggleLockId && state.skills[delta.toggleLockId]) {
            const sk = state.skills[delta.toggleLockId];
            sk.locked = !sk.locked;
            applied.push(`${sk.locked ? 'Locked' : 'Unlocked'} skill: ${sk.name}`);
        }

        if (delta.backfillFromSheet) {
            const candidates = collectSkillsFromSheetAndCodex(
                delta.backfillFromSheet.rpgState,
                delta.backfillFromSheet.classCodex,
            );
            let added = 0;
            for (const c of candidates) {
                const id = slugifySkill(c.name);
                const existed = Boolean(state.skills[id]);
                state = registerSkill(state, c, { force: false });
                if (!existed && state.skills[id]) added++;
            }
            applied.push(`Scanned ${candidates.length} entries (+${added} new skills)`);
        }

        if (delta.upsertForm && delta.upsertForm.name) {
            state = upsertSkillForm(state, delta.upsertForm, { force: Boolean(delta.force ?? true) });
            state = registerFormSkills(state, delta.upsertForm);
            applied.push(`Form: ${delta.upsertForm.name}`);
        }

        if (delta.deleteFormId && state.forms[delta.deleteFormId]) {
            delete state.forms[delta.deleteFormId];
            applied.push(`Deleted form: ${delta.deleteFormId}`);
        }

        if (delta.upsertRace && delta.upsertRace.name) {
            state = upsertSkillRace(state, delta.upsertRace, { force: Boolean(delta.force ?? true) });
            applied.push(`Race: ${delta.upsertRace.name}`);
        }

        if (delta.deleteRaceId && state.races[delta.deleteRaceId]) {
            const rName = state.races[delta.deleteRaceId].name;
            state = deleteSkillRace(state, delta.deleteRaceId);
            applied.push(`Deleted race: ${rName}`);
        }

        if (delta.toggleRaceLockId && state.races[delta.toggleRaceLockId]) {
            const rc = state.races[delta.toggleRaceLockId];
            rc.locked = !rc.locked;
            applied.push(`${rc.locked ? 'Locked' : 'Unlocked'} race: ${rc.name}`);
        }

        if (delta.importJson && typeof delta.importJson === 'object') {
            if (delta.importJson.skills && typeof delta.importJson.skills === 'object') {
                for (const sk of Object.values(delta.importJson.skills)) {
                    if (sk?.name) state = registerSkill(state, sk, { force: Boolean(delta.force) });
                }
            }
            if (delta.importJson.forms && typeof delta.importJson.forms === 'object') {
                for (const fm of Object.values(delta.importJson.forms)) {
                    if (fm?.name) {
                        state = upsertSkillForm(state, fm, { force: Boolean(delta.force) });
                        state = registerFormSkills(state, fm);
                    }
                }
            }
            if (delta.importJson.races && typeof delta.importJson.races === 'object') {
                for (const rc of Object.values(delta.importJson.races)) {
                    if (rc?.name) {
                        state = upsertSkillRace(state, rc, { force: Boolean(delta.force) });
                    }
                }
            }
            applied.push('Imported Skill Registry JSON');
        }

        if (delta.hydrateFromLorebook && typeof delta.hydrateFromLorebook === 'object') {
            let count = 0;
            for (const sk of Object.values(delta.hydrateFromLorebook.skills || {})) {
                if (sk?.name) {
                    state = registerSkill(state, { ...normalizeSkillEntry(sk), source: sk.source || 'lorebook' }, { force: false });
                    count++;
                }
            }
            for (const fm of Object.values(delta.hydrateFromLorebook.forms || {})) {
                if (fm?.name) {
                    const norm = normalizeSkillForm(fm);
                    if (!state.forms[norm.id]) {
                        state.forms[norm.id] = norm;
                        state = registerFormSkills(state, norm);
                    }
                }
            }
            for (const rc of Object.values(delta.hydrateFromLorebook.races || {})) {
                if (rc?.name) {
                    const norm = normalizeSkillRace(rc);
                    if (!state.races[norm.id]) state.races[norm.id] = norm;
                    count++;
                }
            }
            if (count > 0) applied.push(`Hydrated ${count} skill/race(s) from Lorebook`);
        }

        if (delta.registerClass && delta.registerClass.name) {
            const id = delta.registerClass.id || delta.registerClass.name.toLowerCase().replace(/[^a-z0-9]+/g, '_');
            state.classes[id] = { ...delta.registerClass, id };
            applied.push(`Class: ${delta.registerClass.name}`);
        }
        if (delta.registerRuleset && delta.registerRuleset.name) {
            const norm = normalizeCustomRuleset(delta.registerRuleset);
            state.customRulesets[norm.id] = norm;
            applied.push(`Ruleset: ${norm.name}`);
        }

        return { state, applied, notes };
    },

    projectForPrompt() {
        return null; // Skills are consumed directly by Combat Engine, Codex & HUD
    },
};
