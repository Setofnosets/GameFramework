/**
 * Event-sourced, swipe-safe store module for the Dynamic Class System (`id: 'classSystem'`).
 * Pure JS — zero DOM/SillyTavern dependencies.
 */

import { deepClone } from '../core/store/json-patch.js';
import {
    createEmptyClassState,
    buildFallbackClassCard,
    applyClassEvent,
    transitionClass,
    completeCapstoneTrial,
    applyCombatMasteryTick,
    applyMasteryTick,
    mergeDiscoveredOptions,
    mergeClassCardData,
    slugifyClass,
    syncPartyCompanionsIntoState,
    applyPartyCombatMasteryTicks,
    applyPartyLevelUpMasteryTicks,
    closeAmbitionHook,
    removeAmbitionHook,
    unlockReclaimClass,
    pruneUnusedPastStarterClasses,
    clearPlaceholderClass,
} from '../core/class-system/engine.js';
import {
    setCharacterRace,
    awakenCharacterBloodline,
    evolveCharacterRace,
    reclaimCharacterRace,
    setActiveTransformationForm,
    clearActiveTransformationForm,
    setLineageAmbition,
    clearLineageAmbition,
    closeLineageHook,
    removeLineageHook,
    upsertEvolutionOption,
    upsertTransformationOption,
    resolveStepActiveHooks,
} from '../core/class-system/races.js';
import { CLASS_MASTERY_TICK_AMOUNTS } from '../core/class-system/constants.js';

/** Adds a class card's promotion seeds to a character's roster (once each). */
function seedPromotions(holder, classId, card) {
    if (!holder || !card?.promotionSeeds?.length) return;
    holder.roster = holder.roster || { promotions: [], hybrids: [], discoverables: [] };
    holder.roster.promotions = holder.roster.promotions || [];
    for (const seed of card.promotionSeeds) {
        const sid = slugifyClass(seed.name);
        if (holder.roster.promotions.some(p => slugifyClass(p.name) === sid)) continue;
        holder.roster.promotions.push({
            id: `prom_${sid}`,
            name: seed.name,
            classId: sid,
            kind: 'promotion',
            condition: seed.condition || '',
            brief: seed.brief || '',
            status: 'available',
            fromClassId: classId,
        });
    }
}

export const classSystemModule = {
    id: 'classSystem',
    label: 'Dynamic Class System',

    empty() {
        // Nobody starts with a class: the PC's class is seeded from the sheet / creator,
        // companions' from their own sheets or the story.
        return {
            state: createEmptyClassState(''),
            codex: {},
            lastToasts: [],
        };
    },

    apply(prevState, delta, ctx = {}) {
        const root = deepClone(prevState || this.empty());
        const applied = [];
        const notes = [];
        const toasts = [];
        if (!delta || typeof delta !== 'object') return { state: root, applied, notes };

        const requireCapstone = Boolean(ctx.config?.classSystem?.requireCapstone);
        const allowLewdClasses = Boolean(ctx.config?.classSystem?.allowLewdClasses);
        const masterySpeed = Number(ctx.config?.classSystem?.masterySpeed || 1);
        const trackCompanions = Boolean(ctx.config?.classSystem?.trackCompanions);
        const racesEnabled = Boolean(ctx.config?.classSystem?.racesEnabled);
        const evolutionsEnabled = racesEnabled && Boolean(ctx.config?.classSystem?.raceEvolutionsEnabled);
        const transformationsEnabled = racesEnabled && Boolean(ctx.config?.classSystem?.transformationsEnabled);
        const level = Number(ctx.level || 1);
        const pcName = String(ctx.pcName || '');
        const races = ctx.races || {};
        const forms = ctx.forms || {};
        root.appliedNarrativeMsgIds = Array.isArray(root.appliedNarrativeMsgIds) ? root.appliedNarrativeMsgIds : [];
        root.state.companions = root.state.companions || {};
        // Old chats: drop the unused placeholder Warrior left behind as an unlocked past class.
        pruneUnusedPastStarterClasses(root.state);
        for (const comp of Object.values(root.state.companions)) if (comp) pruneUnusedPastStarterClasses(comp);
        // A sheet "N/A" / "None" seeded as a class means classless: clear it so the story can set the real one.
        clearPlaceholderClass(root.state);
        for (const comp of Object.values(root.state.companions)) if (comp) clearPlaceholderClass(comp);

        const getTarget = () => (delta.targetCompanionId && root.state.companions[delta.targetCompanionId])
            ? root.state.companions[delta.targetCompanionId]
            : root.state;
        const setTarget = (nextSub) => {
            if (delta.targetCompanionId && root.state.companions[delta.targetCompanionId]) {
                root.state.companions[delta.targetCompanionId] = nextSub;
            } else {
                root.state = nextSub;
            }
        };

        if (delta.upsertCard && delta.upsertCard.name) {
            const id = delta.upsertCard.id || slugifyClass(delta.upsertCard.name);
            root.codex[id] = mergeClassCardData(root.codex[id], { ...delta.upsertCard, id }, { force: Boolean(delta.force) });
            // Seed promotion paths for every character whose active class this is
            for (const holder of [root.state, ...Object.values(root.state.companions || {})]) {
                if (holder && holder.activeClassId === id) seedPromotions(holder, id, root.codex[id]);
            }
            applied.push(`Saved class card: ${delta.upsertCard.name}`);
        }

        if (delta.deleteCardId && root.codex[delta.deleteCardId] && delta.deleteCardId !== root.state.activeClassId) {
            const nm = root.codex[delta.deleteCardId].name;
            delete root.codex[delta.deleteCardId];
            applied.push(`Deleted class card: ${nm}`);
        }

        if (delta.toggleCardLockId && root.codex[delta.toggleCardLockId]) {
            const c = root.codex[delta.toggleCardLockId];
            c.locked = !c.locked;
            applied.push(`${c.locked ? 'Locked' : 'Unlocked'} class card: ${c.name}`);
        }

        if (delta.hydrateCards && typeof delta.hydrateCards === 'object') {
            let count = 0;
            for (const card of Object.values(delta.hydrateCards)) {
                if (!card?.name) continue;
                const cid = card.id || slugifyClass(card.name);
                root.codex[cid] = mergeClassCardData(root.codex[cid], { ...card, id: cid }, { force: false });
                count++;
            }
            if (count > 0) applied.push(`Hydrated ${count} class card(s) from Lorebook`);
        }

        if (delta.syncPartyCompanions) {
            root.state = syncPartyCompanionsIntoState(root.state, delta.syncPartyCompanions);
            applied.push('Synced party companions');
        }

        if (delta.companionAction && delta.companionAction.companionId && root.state.companions[delta.companionAction.companionId]) {
            const cid = delta.companionAction.companionId;
            const act = delta.companionAction.action;
            if (act === 'pause') { root.state.companions[cid].paused = true; applied.push(`Paused ${root.state.companions[cid].name}`); }
            else if (act === 'resume') { root.state.companions[cid].paused = false; applied.push(`Resumed ${root.state.companions[cid].name}`); }
            else if (act === 'remove') { const nm = root.state.companions[cid].name; delete root.state.companions[cid]; applied.push(`Removed companion ${nm}`); }
        }

        if (Array.isArray(delta.events)) {
            const msgKey = delta.msgUid ? String(delta.msgUid) : '';
            const isClerk = ctx.source === 'clerk';
            for (const ev of delta.events) {
                // Dedupe: if inline narrator annotation already awarded mastery for this message, skip Clerk's duplicate
                if (isClerk && ev.type === 'mastery_progress' && !ev.targetCharacter && msgKey && root.appliedNarrativeMsgIds.includes(msgKey)) {
                    notes.push(`Skipped duplicate Clerk mastery tick for ${msgKey}`);
                    continue;
                }
                const res = applyClassEvent(root.state, ev, {
                    requireCapstone,
                    allowLewdClasses,
                    masterySpeed,
                    level,
                    codex: root.codex,
                    trackCompanions,
                    pcName,
                    racesEnabled,
                    evolutionsEnabled,
                    transformationsEnabled,
                    races,
                    forms,
                });
                root.state = res.state;
                toasts.push(...(res.toasts || []));
                applied.push(`Class event: ${ev.type}`);
                if (!isClerk && ev.type === 'mastery_progress' && !ev.targetCharacter && msgKey && !root.appliedNarrativeMsgIds.includes(msgKey)) {
                    root.appliedNarrativeMsgIds.push(msgKey);
                    if (root.appliedNarrativeMsgIds.length > 30) root.appliedNarrativeMsgIds = root.appliedNarrativeMsgIds.slice(-30);
                }
            }
        }

        if (delta.transition) {
            const res = transitionClass(getTarget(), { ...delta.transition, codex: root.codex });
            setTarget(res.state);
            toasts.push(...(res.toasts || []));
            if (res.state.activeClassId && !root.codex[res.state.activeClassId]) {
                root.codex[res.state.activeClassId] = buildFallbackClassCard(res.state.activeClassName, ctx.schema);
                seedPromotions(getTarget(), res.state.activeClassId, root.codex[res.state.activeClassId]);
            }
            applied.push(`Transition -> ${res.state.activeClassName}`);
        }

        if (delta.unlockReclaimClass) {
            const res = unlockReclaimClass(getTarget(), delta.unlockReclaimClass);
            setTarget(res.state);
            applied.push(`Unlocked reclaim for ${delta.unlockReclaimClass}`);
        }

        if (delta.completeCapstone) {
            const res = completeCapstoneTrial(getTarget());
            setTarget(res.state);
            toasts.push(...res.toasts);
            applied.push(`Capstone completed`);
        }

        if (delta.combatTick) {
            const res = applyCombatMasteryTick(root.state, { ...delta.combatTick, requireCapstone, masterySpeed, level, codex: root.codex });
            root.state = res.state;
            toasts.push(...res.toasts);
            if (res.awarded > 0) applied.push(`Combat mastery +${res.awarded}`);
            if (trackCompanions) {
                const pRes = applyPartyCombatMasteryTicks(root.state, delta.combatTick, { masterySpeed, level, codex: root.codex });
                root.state = pRes.state;
                toasts.push(...(pRes.toasts || []));
            }
        }

        if (delta.levelUpTick) {
            const res = applyMasteryTick(root.state, CLASS_MASTERY_TICK_AMOUNTS.levelUp, { requireCapstone, masterySpeed, level, codex: root.codex, reason: 'Level Up' });
            root.state = res.state;
            toasts.push(...res.toasts);
            applied.push(`Level-up mastery +${CLASS_MASTERY_TICK_AMOUNTS.levelUp}`);
            if (trackCompanions) {
                const pRes = applyPartyLevelUpMasteryTicks(root.state, level, { masterySpeed, codex: root.codex });
                root.state = pRes.state;
                toasts.push(...(pRes.toasts || []));
            }
        }

        if (delta.mergeDiscovery) {
            const res = mergeDiscoveredOptions(getTarget(), { ...delta.mergeDiscovery, allowLewdClasses });
            setTarget(res.state);
            if (res.added > 0) {
                toasts.push({ level: 'info', text: `Discovered ${res.added} new class option(s)!` });
                applied.push(`Discovered +${res.added} classes`);
            }
        }

        if (delta.pinAmbition) {
            const tgt = getTarget();
            tgt.ambition = deepClone(delta.pinAmbition);
            setTarget(tgt);
            toasts.push({ level: 'info', text: `Pinned Ambition: ${delta.pinAmbition.targetName}` });
            applied.push(`Pinned ${delta.pinAmbition.targetName}`);
        }

        if (delta.clearAmbition) {
            const tgt = getTarget();
            tgt.ambition = null;
            setTarget(tgt);
            applied.push('Cleared Ambition');
        }

        if (delta.toggleAmbitionStep) {
            const tgt = getTarget();
            if (tgt.ambition) {
                const st = tgt.ambition.steps.find(s => s.id === delta.toggleAmbitionStep);
                if (st) {
                    st.done = !st.done;
                    if (st.done) resolveStepActiveHooks(st);
                    tgt.ambition.status = tgt.ambition.steps.every(s => s.done) ? 'ready' : 'active';
                    setTarget(tgt);
                    applied.push(`Toggled ambition step`);
                }
            }
        }

        if (delta.closeHook) {
            const res = closeAmbitionHook(getTarget(), delta.closeHook.hookId || delta.closeHook.query, { stepId: delta.closeHook.stepId || '', reason: delta.closeHook.reason || 'Closed by user' });
            setTarget(res.state);
            applied.push('Closed ambition hook');
        }

        if (delta.removeHook) {
            const res = removeAmbitionHook(getTarget(), delta.removeHook.hookId, delta.removeHook.stepId || '');
            setTarget(res.state);
            applied.push('Removed ambition hook');
        }

        if (delta.raceAction && typeof delta.raceAction === 'object') {
            const act = delta.raceAction;
            let tgt = getTarget();
            let res = null;
            if (act.type === 'setRace') res = setCharacterRace(tgt, act.raceName, { codexRaces: races });
            else if (act.type === 'awakenBloodline') res = awakenCharacterBloodline(tgt, { raceName: act.raceName, reason: act.reason });
            else if (act.type === 'evolveRace') res = evolveCharacterRace(tgt, { newRace: act.newRace, reason: act.reason, codexRaces: races });
            else if (act.type === 'reclaimRace') res = reclaimCharacterRace(tgt, act.raceName, { reason: act.reason });
            else if (act.type === 'activateForm') res = setActiveTransformationForm(tgt, act.formName, { forms });
            else if (act.type === 'clearForm') res = clearActiveTransformationForm(tgt);
            else if (act.type === 'pinLineageAmbition') res = setLineageAmbition(tgt, act);
            else if (act.type === 'clearLineageAmbition') res = clearLineageAmbition(tgt);
            else if (act.type === 'closeLineageHook') res = closeLineageHook(tgt, act.hookId || act.query, { stepId: act.stepId || '', reason: act.reason || 'Closed by user' });
            else if (act.type === 'removeLineageHook') res = removeLineageHook(tgt, act.hookId, act.stepId || '');
            else if (act.type === 'toggleLineageStep' && tgt.raceAmbition) {
                const st = tgt.raceAmbition.steps.find(s => s.id === act.stepId);
                if (st) {
                    st.done = !st.done;
                    if (st.done) resolveStepActiveHooks(st);
                    tgt.raceAmbition.status = tgt.raceAmbition.steps.every(s => s.done) ? 'ready' : 'active';
                    res = { state: tgt, toasts: [] };
                }
            } else if (act.type === 'mergeRaceDiscovery') {
                for (const e of act.evolutions || []) tgt = upsertEvolutionOption(tgt, e, { allowLewdClasses }).state;
                for (const t of act.transformations || []) tgt = upsertTransformationOption(tgt, t, { allowLewdClasses }).state;
                res = { state: tgt, toasts: [] };
            }
            if (res?.state) {
                setTarget(res.state);
                toasts.push(...(res.toasts || []));
                applied.push(`Race action: ${act.type}`);
            }
        }

        root.lastToasts = toasts.slice(0, 3);
        return { state: root, applied, notes };
    },

    projectForPrompt() {
        return null; // Injected via buildClassSystemContext in composer.js
    },
};
