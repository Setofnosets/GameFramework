/**
 * Event-sourced swipe-safe Spatial Maps store module (`id: 'maps'`).
 * Pure JS — zero DOM/SillyTavern dependencies.
 */

import { deepClone } from '../core/store/json-patch.js';
import {
    validateTopology,
    validateAndMergeAssets,
    applyMapTransactions,
    projectDungeonReality,
    attachSubSite,
    addAreaToSite,
    updateAreaInSite,
    deleteAreaFromSite,
    connectAreasInSite,
    importMapPackage,
} from '../core/maps/dungeon-map.js';

export function createSampleDungeonSite(name = 'Sunken Watchtower') {
    const topo = validateTopology({
        id: 'sunken_watchtower',
        name,
        scale: 'dungeon',
        activeAreaId: 'entry',
        areas: [
            { id: 'entry', name: 'Collapsed Gatehouse', kind: 'entry', playerKnowledge: 'VISITED', connections: [{ to: 'hall' }, { to: 'guardroom' }] },
            { id: 'hall', name: 'Flooded Nave', kind: 'chamber', playerKnowledge: 'DISCOVERED', connections: [{ to: 'entry' }, { to: 'vault', locked: true, door: 'Iron Gate' }] },
            { id: 'guardroom', name: 'Old Guardroom', kind: 'chamber', playerKnowledge: 'DISCOVERED', connections: [{ to: 'entry' }] },
            { id: 'vault', name: 'Reliquary Vault', kind: 'boss', playerKnowledge: 'UNREVEALED', connections: [{ to: 'hall', locked: true, door: 'Iron Gate' }] },
        ],
    });
    const merged = validateAndMergeAssets(topo.site, [
        { id: 'a1', areaId: 'guardroom', type: 'LOOT', name: 'Rusty Iron Key', playerKnowledge: 'UNREVEALED' },
        { id: 'a2', areaId: 'hall', type: 'CREATURE', name: 'Bog Stalker', playerKnowledge: 'SUSPECTED' },
        { id: 'a3', areaId: 'vault', type: 'LOOT', name: 'Silver Astrolabe', playerKnowledge: 'UNREVEALED' },
    ]);
    return merged.site;
}

export const mapsModule = {
    id: 'maps',
    label: 'Dungeon Reality & Spatial Maps',

    empty() {
        return {
            activeSiteId: null,
            sites: {},
        };
    },

    apply(prevState, delta, ctx = {}) {
        const state = deepClone(prevState || this.empty());
        const applied = [];
        const notes = [];
        if (!delta || typeof delta !== 'object') return { state, applied, notes };

        if (delta.importPackage) {
            const imported = importMapPackage(delta.importPackage);
            if (imported.ok && imported.state) {
                state.sites = imported.state.sites;
                state.activeSiteId = imported.state.activeSiteId;
                applied.push(`Imported ${Object.keys(state.sites).length} site(s)`);
            } else {
                notes.push(imported.error || 'Import package failed');
            }
        }

        if (delta.upsertSite && delta.upsertSite.id) {
            state.sites[delta.upsertSite.id] = deepClone(delta.upsertSite);
            state.activeSiteId = delta.upsertSite.id;
            applied.push(`Site: ${delta.upsertSite.name}`);
        }

        if (delta.attachSubSite) {
            const res = attachSubSite(state, delta.attachSubSite);
            if (res.ok) {
                state.sites = res.state.sites;
                applied.push(`Sub-site: ${res.childSite.name}`);
            } else {
                notes.push(res.error);
            }
        }

        if (delta.setActiveSite && state.sites[delta.setActiveSite]) {
            state.activeSiteId = delta.setActiveSite;
            applied.push(`Active site -> ${delta.setActiveSite}`);
        }

        const targetSiteId = delta.siteId || state.activeSiteId;

        if (delta.addArea && targetSiteId && state.sites[targetSiteId]) {
            const res = addAreaToSite(state.sites[targetSiteId], delta.addArea);
            if (res.ok) {
                state.sites[targetSiteId] = res.site;
                applied.push(`+Area ${res.site.areas[res.areaId].name}`);
            } else {
                notes.push(res.error);
            }
        }

        if (delta.updateArea && targetSiteId && state.sites[targetSiteId]) {
            const { areaId, patch } = delta.updateArea;
            const res = updateAreaInSite(state.sites[targetSiteId], areaId, patch || delta.updateArea);
            if (res.ok) {
                state.sites[targetSiteId] = res.site;
                applied.push(`Updated area ${areaId}`);
            } else {
                notes.push(res.error);
            }
        }

        if (delta.deleteArea && targetSiteId && state.sites[targetSiteId]) {
            const areaId = typeof delta.deleteArea === 'string' ? delta.deleteArea : delta.deleteArea.areaId;
            const res = deleteAreaFromSite(state.sites[targetSiteId], areaId);
            if (res.ok) {
                state.sites[targetSiteId] = res.site;
                applied.push(`-Area ${areaId}`);
            } else {
                notes.push(res.error);
            }
        }

        if (delta.connectAreas && targetSiteId && state.sites[targetSiteId]) {
            const { fromId, toId, door, locked, disconnect } = delta.connectAreas;
            const res = connectAreasInSite(state.sites[targetSiteId], fromId, toId, { door, locked, disconnect });
            if (res.ok) {
                state.sites[targetSiteId] = res.site;
                applied.push(`${disconnect ? 'Disconnected' : 'Connected'} ${fromId} <-> ${toId}`);
            } else {
                notes.push(res.error);
            }
        }

        if (delta.toggleRevealAll !== undefined && targetSiteId && state.sites[targetSiteId]) {
            const site = state.sites[targetSiteId];
            site.revealAll = typeof delta.toggleRevealAll === 'boolean' ? delta.toggleRevealAll : !site.revealAll;
            applied.push(`GM Reveal All: ${site.revealAll ? 'ON' : 'OFF'}`);
        }

        if (Array.isArray(delta.transactions) && targetSiteId && state.sites[targetSiteId]) {
            const res = applyMapTransactions(state.sites[targetSiteId], delta.transactions, { isUser: ctx.source === 'user' });
            state.sites[targetSiteId] = res.site;
            applied.push(...res.applied);
            notes.push(...res.rejected);
        }

        return { state, applied, notes };
    },

    projectForPrompt(state) {
        if (!state?.activeSiteId || !state.sites?.[state.activeSiteId]) return null;
        return projectDungeonReality(state.sites[state.activeSiteId]);
    },
};
