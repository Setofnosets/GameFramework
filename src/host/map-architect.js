/**
 * Two-Pass Map Architect & Clock-Driven Map Evolution Host Controller.
 */

import { getContext, sendLlmRequest } from './st.js';
import { createChatCommitGuard, chatCommitResult } from './pass-affinity.js';
import { parseClerkResponse } from '../modules/clerk-protocol.js';
import {
    validateTopology,
    validateAndMergeAssets,
    shouldEvolveSite,
    formatNarratorSiteActivity,
} from '../core/maps/dungeon-map.js';

export function createMapArchitectController({ store, getConfig, onUpdated }) {
    async function generateSiteMap({ siteName = 'Uncharted Ruins', scale = 'dungeon', contextText = '' } = {}) {
        const chatId = getContext()?.chatId;
        if (!chatId) throw new Error('No active chat');
        const canCommit = createChatCommitGuard(chatId, () => getContext()?.chatId);
        const cfg = getConfig();
        const profileId = cfg.workers?.overrides?.wizards || cfg.workers?.defaultClerkProfileId || '';

        // Pass 1: Topology (locked before asset placement)
        const p1Raw = chatCommitResult(
            canCommit,
            await sendLlmRequest({
                profileId,
                maxTokens: cfg.workers?.maxTokens || 4000,
                messages: [
                    {
                        role: 'system',
                        content: 'You are Map Architect (Pass 1: Topology). Return ONLY JSON: { "id": "slug", "name": "...", "scale": "dungeon|interior|settlement", "areas": [{ "id": "a1", "name": "...", "kind": "entry|chamber|boss", "description": "...", "connections": [{ "to": "a2", "door": "", "locked": false }] }] }',
                    },
                    { role: 'user', content: `Site: ${siteName} (${scale})\nContext:\n${String(contextText || '').slice(0, 1500)}` },
                ],
            })
        );
        const p1Parsed = parseClerkResponse(p1Raw);
        if (!p1Parsed.ok) throw new Error(`Map Pass 1 parse error: ${p1Parsed.parseError}`);
        const topo = validateTopology(p1Parsed.updates);
        if (!topo.ok) throw new Error(`Map topology invalid: ${topo.error}`);

        // Pass 2: Asset Placement (cannot alter locked topology)
        const p2Raw = chatCommitResult(
            canCommit,
            await sendLlmRequest({
                profileId,
                maxTokens: cfg.workers?.maxTokens || 4000,
                messages: [
                    {
                        role: 'system',
                        content: 'You are Map Architect (Pass 2: Assets). Place creatures, traps, loot, and objects into existing area IDs ONLY. Return ONLY JSON: { "assets": [{ "id": "as1", "areaId": "a1", "type": "CREATURE|TRAP|LOOT|OBJECT|BARRIER", "name": "...", "count": 1 }] }',
                    },
                    { role: 'user', content: `Locked Areas: ${JSON.stringify(Object.keys(topo.site.areas))}\nSite: ${topo.site.name}` },
                ],
            })
        );
        const p2Parsed = parseClerkResponse(p2Raw);
        const merged = p2Parsed.ok
            ? validateAndMergeAssets(topo.site, p2Parsed.updates.assets || [])
            : { site: topo.site, rejected: [] };

        store.recordUserEdit('maps', {
            delta: { upsertSite: merged.site },
            summary: `Mapped ${merged.site.name}`,
        });
        onUpdated?.();
        return merged.site;
    }

    async function evolveActiveSite({ force = false } = {}) {
        const maps = store.getState('maps');
        const site = maps?.activeSiteId ? maps.sites?.[maps.activeSiteId] : null;
        if (!site) return null;
        const cfg = getConfig();
        const worldTime = store.getState('world')?.time || '';
        const check = shouldEvolveSite(site, worldTime, cfg.maps?.evolutionIntervalHours ?? 12);
        if (!check.due && !force) return null;

        const chatId = getContext()?.chatId;
        if (!chatId) return null;
        const canCommit = createChatCommitGuard(chatId, () => getContext()?.chatId);
        const raw = chatCommitResult(
            canCommit,
            await sendLlmRequest({
                profileId: cfg.workers?.overrides?.worldProgression || cfg.workers?.defaultClerkProfileId || '',
                maxTokens: cfg.workers?.maxTokens || 4000,
                messages: [
                    {
                        role: 'system',
                        content: 'You are the Map Evolution Simulator. Return ONLY JSON: { "transactions": [{ "operation_id": "evo_1", "type": "MOVE_ASSET|ADD_ASSET|SET_ASSET", ... }] }',
                    },
                    { role: 'user', content: `Elapsed: ${check.elapsedHours || 12}h\nSite:\n${JSON.stringify(site).slice(0, 2500)}` },
                ],
            })
        );
        const parsed = parseClerkResponse(raw);
        if (!parsed.ok) return { ok: false, error: parsed.parseError };
        if (Array.isArray(parsed.updates.transactions) && parsed.updates.transactions.length) {
            store.recordUserEdit('maps', { delta: { transactions: parsed.updates.transactions }, summary: 'Map Evolution tick' });
        }
        onUpdated?.();
        return { ok: true, count: parsed.updates.transactions?.length || 0 };
    }

    async function updateMapFromTurn({ prose = '', worldState = null } = {}) {
        const maps = store.getState('maps');
        const site = maps?.activeSiteId ? maps.sites?.[maps.activeSiteId] : null;
        if (!site || !String(prose || '').trim()) return { ok: true, count: 0, digest: '' };

        const chatId = getContext()?.chatId;
        if (!chatId) return { ok: false, error: 'No active chat' };
        const canCommit = createChatCommitGuard(chatId, () => getContext()?.chatId);
        const cfg = getConfig();
        const profileId = cfg.workers?.overrides?.maps || cfg.workers?.defaultClerkProfileId || '';

        const areaSummary = Object.values(site.areas || {}).map(a => ({
            id: a.id,
            name: a.name,
            connections: (a.connections || []).map(c => c.to),
        }));
        const assetSummary = Object.values(site.assets || {}).map(as => ({
            id: as.id,
            areaId: as.areaId,
            type: as.type,
            name: as.name,
            status: as.status,
            playerKnowledge: as.playerKnowledge,
        }));

        const raw = chatCommitResult(
            canCommit,
            await sendLlmRequest({
                profileId,
                maxTokens: cfg.workers?.maxTokens || 2000,
                messages: [
                    {
                        role: 'system',
                        content: 'You are the Spatial Map Updater. Extract ONLY concrete movement or asset changes explicitly stated in the turn prose. Return ONLY JSON: { "transactions": [{ "operation_id": "turn_1", "type": "MOVE_PARTY|SET_ASSET|MOVE_ASSET|ADD_ASSET", ... }] }. If no spatial changes occurred, return { "transactions": [] }.',
                    },
                    {
                        role: 'user',
                        content: [
                            `Active Site: ${site.name} (current area: ${site.activeAreaId || 'unknown'})`,
                            `World Location: ${worldState?.location || ''}`,
                            `Areas: ${JSON.stringify(areaSummary)}`,
                            `Assets: ${JSON.stringify(assetSummary)}`,
                            `Turn Prose:\n${String(prose).slice(0, 2500)}`,
                        ].join('\n'),
                    },
                ],
            })
        );

        const parsed = parseClerkResponse(raw);
        if (!parsed.ok) return { ok: false, error: parsed.parseError };

        const txs = Array.isArray(parsed.updates?.transactions) ? parsed.updates.transactions : [];
        if (txs.length) {
            const stamped = txs.map((tx, idx) => ({
                ...tx,
                operation_id: tx.operation_id || `turn_${Date.now()}_${idx}`,
            }));
            store.recordUserEdit('maps', {
                delta: { transactions: stamped },
                summary: `Turn spatial update (${stamped.length} ops)`,
            });
            onUpdated?.();
            const updatedSite = store.getState('maps')?.sites?.[site.id] || site;
            return {
                ok: true,
                count: stamped.length,
                digest: formatNarratorSiteActivity(updatedSite, stamped),
            };
        }

        return { ok: true, count: 0, digest: '' };
    }

    return { generateSiteMap, evolveActiveSite, updateMapFromTurn };
}
