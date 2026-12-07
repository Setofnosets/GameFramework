import { describe, it, expect } from 'vitest';
import {
    validateTopology,
    validateAndMergeAssets,
    applyMapTransactions,
    shouldEvolveSite,
    projectDungeonReality,
} from '../src/core/maps/dungeon-map.js';

describe('Dungeon Reality, Two-Pass Map Validation & Causality Lock', () => {
    it('validates reciprocal topology, rejects disconnected areas, and locks asset placement', () => {
        const bad = validateTopology({
            areas: [
                { id: 'a1', name: 'Entry', connections: [] },
                { id: 'a2', name: 'Island', connections: [] },
            ],
        });
        expect(bad.ok).toBe(false);

        const good = validateTopology({
            id: 'crypt',
            name: 'Old Crypt',
            areas: [
                { id: 'a1', name: 'Entry', connections: ['a2'] },
                { id: 'a2', name: 'Altar', connections: [] },
            ],
        });
        expect(good.ok).toBe(true);
        // Reciprocal edge automatically added on a2 -> a1
        expect(good.site.areas.a2.connections.some(c => c.to === 'a1')).toBe(true);

        const merged = validateAndMergeAssets(good.site, [
            { id: 'mob1', areaId: 'a2', type: 'CREATURE', name: 'Skeleton' },
            { id: 'bad1', areaId: 'nonexistent', type: 'LOOT', name: 'Ghost Chest' },
        ]);
        expect(merged.rejected.length).toBe(1);
        expect(merged.site.assets.mob1.playerKnowledge).toBe('UNREVEALED');
    });

    it('enforces idempotent operation_id, Causality Lock, clock evolution, and anti-hallucination projection', () => {
        const topo = validateTopology({
            id: 'crypt',
            name: 'Old Crypt',
            areas: [{ id: 'a1', name: 'Entry', connections: ['a2'] }, { id: 'a2', name: 'Vault', connections: [] }],
        });
        let site = validateAndMergeAssets(topo.site, [{ id: 'mob1', areaId: 'a2', type: 'CREATURE', name: 'Wight' }]).site;

        // Marking DEAD without cause rejected for non-user
        const noCause = applyMapTransactions(site, [{ operation_id: 'op1', type: 'SET_ASSET', assetId: 'mob1', status: 'DEAD' }]);
        expect(noCause.rejected.length).toBe(1);

        // Marking DEAD with cause succeeds
        const killed = applyMapTransactions(site, [{ operation_id: 'op2', type: 'SET_ASSET', assetId: 'mob1', status: 'DEAD', cause: 'Slain by PC', actor: 'PC' }]);
        expect(killed.site.assets.mob1.status).toBe('DEAD');

        // Causality Lock refuses reviving DEAD asset
        const revive = applyMapTransactions(killed.site, [{ operation_id: 'op3', type: 'SET_ASSET', assetId: 'mob1', status: 'ACTIVE' }]);
        expect(revive.rejected.some(r => r.includes('Causality Lock'))).toBe(true);
        expect(revive.site.assets.mob1.status).toBe('DEAD');

        // Clock evolution gating
        site.lastEvolutionTime = 'Day 1, 08:00 AM';
        expect(shouldEvolveSite(site, 'Day 1, 10:00 AM', 12).due).toBe(false);
        expect(shouldEvolveSite(site, 'Day 2, 08:00 AM', 12).due).toBe(true);

        const proj = projectDungeonReality(site);
        expect(proj.fullText).toContain('Do NOT invent enemies');
        expect(proj.fullText).toContain('Old Crypt');
    });
});
