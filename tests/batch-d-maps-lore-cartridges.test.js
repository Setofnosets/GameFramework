import { describe, it, expect, vi } from 'vitest';

vi.mock('../src/host/st.js', () => ({
    sendLlmRequest: vi.fn(),
}));
import {
    validateTopology,
    attachSubSite,
    resolveLocationPath,
    formatNarratorSiteActivity,
    addAreaToSite,
    updateAreaInSite,
    deleteAreaFromSite,
    connectAreasInSite,
    exportMapPackage,
    importMapPackage,
} from '../src/core/maps/dungeon-map.js';
import { mapsModule } from '../src/modules/maps-module.js';
import {
    CARTRIDGE_GROUPS,
    exportCartridge,
    validateCartridge,
    applyCartridgeSelective,
} from '../src/core/config/cartridges.js';
import {
    CREATOR_GENRES,
    buildQuickStartCampaign,
} from '../src/host/character-creator.js';

function makeSimpleSite(id, name, areaId = 'a1', areaName = 'Courtyard') {
    return validateTopology({
        id,
        name,
        areas: [{ id: areaId, name: areaName, connections: [] }],
    }).site;
}

describe('Batch D — Hierarchical Maps, CRUD, Cartridges & Quick Start', () => {
    it('enforces hierarchical map hosting depth cap <= 3 and resolves fuzzy breadcrumb paths', () => {
        const root = makeSimpleSite('monastery', 'Blackfriar Monastery', 'court', 'Courtyard');
        const level1 = makeSimpleSite('crypt', 'Lower Crypt', 'hall', 'Bone Hall');
        const level2 = makeSimpleSite('sanctum', 'Inner Sanctum', 'altar', 'Altar Room');
        const level3 = makeSimpleSite('vault', 'Relic Vault', 'chest', 'Gold Alcove');
        const level4 = makeSimpleSite('abyss', 'Too Deep', 'pit', 'Pit');

        let mapsState = { activeSiteId: 'monastery', sites: { monastery: root } };

        const r1 = attachSubSite(mapsState, { parentSiteId: 'monastery', parentAreaId: 'court', childSite: level1 });
        expect(r1.ok).toBe(true);
        expect(r1.childSite.depth).toBe(1);
        mapsState = r1.state;

        const r2 = attachSubSite(mapsState, { parentSiteId: 'crypt', parentAreaId: 'hall', childSite: level2 });
        expect(r2.ok).toBe(true);
        expect(r2.childSite.depth).toBe(2);
        mapsState = r2.state;

        const r3 = attachSubSite(mapsState, { parentSiteId: 'sanctum', parentAreaId: 'altar', childSite: level3 });
        expect(r3.ok).toBe(true);
        expect(r3.childSite.depth).toBe(3);
        mapsState = r3.state;

        // Depth 4 must be rejected
        const r4 = attachSubSite(mapsState, { parentSiteId: 'vault', parentAreaId: 'chest', childSite: level4 });
        expect(r4.ok).toBe(false);
        expect(r4.error).toContain('3');

        // Fuzzy breadcrumb resolution
        const res1 = resolveLocationPath(mapsState, 'Monastery :: Courtyard');
        expect(res1).toBeTruthy();
        expect(res1.siteId).toBe('monastery');
        expect(res1.areaId).toBe('court');
        expect(res1.breadcrumb).toBe('Blackfriar Monastery :: Courtyard');

        const res2 = resolveLocationPath(mapsState, 'Gold Alcove');
        expect(res2).toBeTruthy();
        expect(res2.siteId).toBe('vault');
        expect(res2.breadcrumb).toContain('Blackfriar Monastery :: Lower Crypt :: Inner Sanctum :: Relic Vault :: Gold Alcove');
    });

    it('formats narrator site activity digest and supports full Map CRUD & package export/import', () => {
        let site = makeSimpleSite('tower', 'Watchtower', 'entry', 'Gatehouse');

        const added = addAreaToSite(site, { id: 'armory', name: 'Old Armory', connectTo: ['entry'] });
        expect(added.ok).toBe(true);
        site = added.site;
        expect(site.areas.armory.connections.some(c => c.to === 'entry')).toBe(true);

        const updated = updateAreaInSite(site, 'armory', { name: 'Ruined Armory', playerKnowledge: 'VISITED' });
        expect(updated.ok).toBe(true);
        site = updated.site;
        expect(site.areas.armory.name).toBe('Ruined Armory');

        const disconnected = connectAreasInSite(site, 'entry', 'armory', { disconnect: true });
        expect(disconnected.ok).toBe(true);
        site = disconnected.site;
        expect(site.areas.armory.connections.length).toBe(0);

        const reconnected = connectAreasInSite(site, 'entry', 'armory', { door: 'Oak Door', locked: true });
        expect(reconnected.ok).toBe(true);
        site = reconnected.site;
        expect(site.areas.entry.connections[0].locked).toBe(true);

        const digest = formatNarratorSiteActivity(site, [
            { type: 'MOVE_PARTY', areaId: 'armory' },
            { type: 'ADD_ASSET', areaId: 'armory', name: 'Iron Shield', assetType: 'LOOT' },
        ]);
        expect(digest).toContain('Watchtower');
        expect(digest).toContain('Ruined Armory');
        expect(digest).toContain('Iron Shield');

        const deleted = deleteAreaFromSite(site, 'armory');
        expect(deleted.ok).toBe(true);
        expect(deleted.site.areas.armory).toBeUndefined();

        // Package export / import + mapsModule deltas
        const pkgJson = exportMapPackage({ activeSiteId: 'tower', sites: { tower: site } });
        const imported = importMapPackage(pkgJson);
        expect(imported.ok).toBe(true);
        expect(imported.state.activeSiteId).toBe('tower');

        const modRes = mapsModule.apply(mapsModule.empty(), { importPackage: pkgJson, toggleRevealAll: true });
        expect(modRes.state.sites.tower.revealAll).toBe(true);
    });

    it('exports, validates, and selectively applies Game Cartridges', () => {
        expect(CARTRIDGE_GROUPS).toContain('blueprints');
        expect(CARTRIDGE_GROUPS).toContain('classCodex');

        const sourceConfig = {
            blueprints: { fantasy: { stats: ['STR', 'DEX'] } },
            trackers: { hp: { max: 100 } },
            writing: { style: 'grimdark' },
            rpgCombat: { enabled: true },
        };

        const cart = exportCartridge({
            name: 'Grimdark Fantasy Pack',
            description: 'Core rules + class codex',
            config: sourceConfig,
            classCodex: { warrior: { hpPerLevel: 10 } },
            groups: ['blueprints', 'writing', 'classCodex'],
        });

        const check = validateCartridge(JSON.stringify(cart));
        expect(check.ok).toBe(true);
        expect(check.availableGroups).toEqual(['blueprints', 'writing', 'classCodex']);

        const targetConfig = { writing: { style: 'cozy' }, trackers: { keepMe: true } };
        const applied = applyCartridgeSelective(targetConfig, cart, ['writing', 'classCodex']);
        expect(applied.ok).toBe(true);
        expect(applied.appliedGroups).toEqual(['writing', 'classCodex']);
        expect(applied.config.writing.style).toBe('grimdark');
        expect(applied.config.trackers.keepMe).toBe(true);
        expect(applied.config.blueprints).toBeUndefined();
        expect(applied.extras.classCodex.warrior.hpPerLevel).toBe(10);
    });

    it('builds Instant Action Quick Start campaigns across all supported genres', () => {
        expect(CREATOR_GENRES).toEqual(['fantasy', 'modern', 'scifi', 'horror', 'isekai']);
        for (const genre of CREATOR_GENRES) {
            const quick = buildQuickStartCampaign({ genre });
            expect(quick.genre).toBe(genre);
            expect(quick.pc.name.length).toBeGreaterThan(0);
            expect(quick.pc.gear.length).toBeGreaterThan(0);
            expect(quick.world.location.length).toBeGreaterThan(0);
            expect(quick.classSeed.className).toBe(quick.pc.className);
            expect(quick.openingHook).toContain(quick.world.location);
        }
    });
});
