/**
 * Draft-first races (host side).
 *
 * 1. seed(): gives the PC (and tracked companions) a race from the species already on the RPG
 *    sheet, and registers an uncompiled Draft entry for every race in use, without waiting on an LLM.
 * 2. compileDrafts(): compiles Draft entries in the background, one at a time, each at most once
 *    per session. A failed compile stores the offline placeholder and remembers why.
 */

import {
    buildRaceDraft,
    collectRaceSeeds,
    pickDraftsToCompile,
    slugifyRace,
} from '../core/class-system/races.js';

export function createRaceDraftRunner({ store, getConfig, getRuntime, onUpdated = () => {} }) {
    const attempted = new Set();
    const reasons = new Map(); // raceId -> last fallback reason (this session)
    let running = false;

    const enabled = () => {
        const cfg = getConfig();
        return Boolean(cfg.modules?.classSystem && cfg.classSystem?.racesEnabled);
    };

    function seed() {
        if (!enabled()) return { changed: false };
        const cfg = getConfig();
        const cs = store.getState('classSystem');
        if (!cs?.state) return { changed: false };
        const rpg = store.getState('rpgSheet') || {};
        const trackCompanions = Boolean(cfg.classSystem?.trackCompanions);
        const seeds = collectRaceSeeds({ classState: cs.state, rpgState: rpg, trackCompanions });
        let changed = false;

        if (seeds.pcSpecies) {
            store.recordUserEdit('classSystem', {
                delta: { raceAction: { type: 'setRace', raceName: seeds.pcSpecies } },
                summary: `Race from sheet species: ${seeds.pcSpecies}`,
            });
            changed = true;
        }
        if (seeds.companionSync) {
            store.recordUserEdit('classSystem', {
                delta: { syncPartyCompanions: seeds.companionSync },
                summary: 'Companion races from sheet species',
            });
            changed = true;
        }

        const races = store.getState('skills')?.races || {};
        for (const { name, owners } of seeds.inUse) {
            if (races[slugifyRace(name)]) continue;
            const draft = buildRaceDraft(name, { owners });
            if (!draft) continue;
            store.recordUserEdit('skills', { delta: { upsertRace: draft, force: false }, summary: `Draft race ${name}` });
            changed = true;
        }
        if (changed) {
            try { getRuntime()?.syncClassToRpgSheet?.(); } catch { /* sheet sync is best-effort */ }
            onUpdated();
        }
        return { changed };
    }

    async function compileDrafts({ limit = 2 } = {}) {
        if (running || !enabled()) return { compiled: 0 };
        const runtime = getRuntime();
        if (!runtime?.compileRaceCard) return { compiled: 0 };
        running = true;
        let compiled = 0;
        try {
            const drafts = pickDraftsToCompile(store.getState('skills')?.races || {}, attempted, limit);
            for (const draft of drafts) {
                attempted.add(draft.id);
                const res = await runtime.compileRaceCard(draft.name, { force: true, ownerNames: (draft.owners || []).map(o => o.name) });
                if (!res?.raceCard) continue;
                // Another edit may have compiled or locked it while we waited.
                const now = store.getState('skills')?.races?.[draft.id];
                if (now && (now.locked || now.compiled)) continue;
                store.recordUserEdit('skills', {
                    delta: { upsertRace: { ...res.raceCard, owners: draft.owners || [] }, force: false },
                    summary: `${res.fallback ? 'Placeholder' : 'Compiled'} race ${draft.name}`,
                });
                if (res.fallback) reasons.set(draft.id, res.reason || 'unknown error');
                else reasons.delete(draft.id);
                compiled++;
            }
            if (compiled) {
                try { runtime.syncClassToRpgSheet?.(); } catch { /* best-effort */ }
                onUpdated();
            }
        } finally {
            running = false;
        }
        return { compiled };
    }

    return {
        seed,
        compileDrafts,
        /** seed + background compile; never throws. */
        run() {
            try { seed(); } catch (err) { console.warn('[GameFramework] Race seeding failed:', err); }
            return compileDrafts().catch(err => {
                console.warn('[GameFramework] Draft race compile failed:', err);
                return { compiled: 0 };
            });
        },
        noteReason(raceId, reason) {
            if (!raceId) return;
            if (reason) reasons.set(raceId, reason);
            else reasons.delete(raceId);
        },
        reasonFor: (raceId) => reasons.get(raceId) || '',
        isRunning: () => running,
    };
}
