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
} from '../core/class-system/engine.js';
import { CLASS_MASTERY_TICK_AMOUNTS } from '../core/class-system/constants.js';

export const classSystemModule = {
    id: 'classSystem',
    label: 'Dynamic Class System',

    empty() {
        const init = createEmptyClassState('Warrior');
        const card = buildFallbackClassCard(init.activeClassName);
        if (Array.isArray(card.promotionSeeds) && card.promotionSeeds.length) {
            init.roster.promotions = card.promotionSeeds.map(seed => {
                const sid = slugifyClass(seed.name);
                return {
                    id: `prom_${sid}`,
                    name: seed.name,
                    classId: sid,
                    kind: 'promotion',
                    condition: seed.condition || '',
                    brief: seed.brief || '',
                    status: 'available',
                    fromClassId: init.activeClassId,
                };
            });
        }
        return {
            state: init,
            codex: {
                [init.activeClassId]: card,
            },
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
        const level = Number(ctx.level || 1);
        root.appliedNarrativeMsgIds = Array.isArray(root.appliedNarrativeMsgIds) ? root.appliedNarrativeMsgIds : [];

        if (delta.upsertCard && delta.upsertCard.name) {
            const id = delta.upsertCard.id || slugifyClass(delta.upsertCard.name);
            root.codex[id] = mergeClassCardData(root.codex[id], { ...delta.upsertCard, id }, { force: Boolean(delta.force) });
            // Seed promotion paths if this is the active class
            if (id === root.state.activeClassId && root.codex[id]?.promotionSeeds?.length) {
                root.state.roster.promotions = root.state.roster.promotions || [];
                for (const seed of root.codex[id].promotionSeeds) {
                    const sid = slugifyClass(seed.name);
                    if (!root.state.roster.promotions.some(p => slugifyClass(p.name) === sid)) {
                        root.state.roster.promotions.push({
                            id: `prom_${sid}`,
                            name: seed.name,
                            classId: sid,
                            kind: 'promotion',
                            condition: seed.condition || '',
                            brief: seed.brief || '',
                            status: 'available',
                            fromClassId: id,
                        });
                    }
                }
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

        if (Array.isArray(delta.events)) {
            const msgKey = delta.msgUid ? String(delta.msgUid) : '';
            const isClerk = ctx.source === 'clerk';
            for (const ev of delta.events) {
                // Dedupe: if inline narrator annotation already awarded mastery for this message, skip Clerk's duplicate
                if (isClerk && ev.type === 'mastery_progress' && msgKey && root.appliedNarrativeMsgIds.includes(msgKey)) {
                    notes.push(`Skipped duplicate Clerk mastery tick for ${msgKey}`);
                    continue;
                }
                const res = applyClassEvent(root.state, ev, { requireCapstone, allowLewdClasses, masterySpeed, level, codex: root.codex });
                root.state = res.state;
                toasts.push(...(res.toasts || []));
                applied.push(`Class event: ${ev.type}`);
                if (!isClerk && ev.type === 'mastery_progress' && msgKey && !root.appliedNarrativeMsgIds.includes(msgKey)) {
                    root.appliedNarrativeMsgIds.push(msgKey);
                    if (root.appliedNarrativeMsgIds.length > 30) root.appliedNarrativeMsgIds = root.appliedNarrativeMsgIds.slice(-30);
                }
            }
        }

        if (delta.transition) {
            const res = transitionClass(root.state, { ...delta.transition, codex: root.codex });
            root.state = res.state;
            toasts.push(...(res.toasts || []));
            if (!root.codex[root.state.activeClassId]) {
                root.codex[root.state.activeClassId] = buildFallbackClassCard(root.state.activeClassName, ctx.schema);
            }
            applied.push(`Transition -> ${root.state.activeClassName}`);
        }

        if (delta.completeCapstone) {
            const res = completeCapstoneTrial(root.state);
            root.state = res.state;
            toasts.push(...res.toasts);
            applied.push(`Capstone completed`);
        }

        if (delta.combatTick) {
            const res = applyCombatMasteryTick(root.state, { ...delta.combatTick, requireCapstone, masterySpeed, level, codex: root.codex });
            root.state = res.state;
            toasts.push(...res.toasts);
            if (res.awarded > 0) applied.push(`Combat mastery +${res.awarded}`);
        }

        if (delta.levelUpTick) {
            const res = applyMasteryTick(root.state, CLASS_MASTERY_TICK_AMOUNTS.levelUp, { requireCapstone, masterySpeed, level, codex: root.codex, reason: 'Level Up' });
            root.state = res.state;
            toasts.push(...res.toasts);
            applied.push(`Level-up mastery +${CLASS_MASTERY_TICK_AMOUNTS.levelUp}`);
        }

        if (delta.mergeDiscovery) {
            const res = mergeDiscoveredOptions(root.state, { ...delta.mergeDiscovery, allowLewdClasses });
            root.state = res.state;
            if (res.added > 0) {
                toasts.push({ level: 'info', text: `Discovered ${res.added} new class option(s)!` });
                applied.push(`Discovered +${res.added} classes`);
            }
        }

        if (delta.pinAmbition) {
            root.state.ambition = deepClone(delta.pinAmbition);
            toasts.push({ level: 'info', text: `Pinned Ambition: ${delta.pinAmbition.targetName}` });
            applied.push(`Pinned ${delta.pinAmbition.targetName}`);
        }

        if (delta.clearAmbition) {
            root.state.ambition = null;
            applied.push('Cleared Ambition');
        }

        if (delta.toggleAmbitionStep && root.state.ambition) {
            const st = root.state.ambition.steps.find(s => s.id === delta.toggleAmbitionStep);
            if (st) {
                st.done = !st.done;
                root.state.ambition.status = root.state.ambition.steps.every(s => s.done) ? 'ready' : 'active';
                applied.push(`Toggled ambition step`);
            }
        }

        root.lastToasts = toasts.slice(0, 3);
        return { state: root, applied, notes };
    },

    projectForPrompt() {
        return null; // Injected via buildClassSystemContext in composer.js
    },
};
