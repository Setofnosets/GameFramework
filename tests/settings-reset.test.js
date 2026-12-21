import { describe, it, expect, vi, beforeEach } from 'vitest';

const host = vi.hoisted(() => ({ extension_settings: {} }));
vi.mock('../src/host/st.js', () => ({
    extension_settings: host.extension_settings,
    getContext: () => ({}),
    saveSettingsDebounced: vi.fn(),
    saveMetadataDebounced: vi.fn(),
    saveChat: vi.fn(),
    getRequestHeaders: () => ({}),
    name1: 'Alex',
}));

import {
    BLUEPRINTS,
    MODULE_CATALOG,
    TAB_CONFIG_KEYS,
    applyBlueprintToConfig,
    createDefaultConfig,
} from '../src/core/config/blueprints.js';
import { TAB_USER_CONTENT, buildTabPatch, getRulesetChange, listUserContent } from '../src/core/config/reset.js';
import { getEffectiveConfig, getSettingsRoot, resetTabs, setTabScope, updateScopedConfig } from '../src/host/storage.js';
import { applyReset } from '../src/ui/tab-reset-dialog.js';
import { createStateStore } from '../src/core/store/store.js';
import { getRuleset, RULESET_PACKS } from '../src/core/rulesets/rulesets.js';
import { progressionSnapshotOutdated, rpgSheetModule } from '../src/modules/rpg-sheet.js';

const CHAR = 'alice.png';
const ALL_TABS = Object.keys(TAB_CONFIG_KEYS);
const snapshot = () => JSON.parse(JSON.stringify(getSettingsRoot()));

beforeEach(() => { delete host.extension_settings.game_framework; });

describe('blueprint switching', () => {
    it('turns off modules the new blueprint does not mention', () => {
        const next = applyBlueprintToConfig(createDefaultConfig('full_rpg'), 'lite_rp');
        const on = Object.keys(next.modules).filter(k => next.modules[k]).sort();
        expect(on).toEqual(['bonds', 'npcs', 'world']);
        expect(next.diceStrictness).toBe('off');
    });

    it('gives every blueprint an explicit value for every module', () => {
        for (const id of Object.keys(BLUEPRINTS)) {
            expect(Object.keys(createDefaultConfig(id).modules).sort()).toEqual(Object.keys(MODULE_CATALOG).sort());
        }
    });
});

describe('buildTabPatch', () => {
    it('only lists user content that lives under a key its tab owns', () => {
        const defaults = createDefaultConfig();
        for (const [tabId, entries] of Object.entries(TAB_USER_CONTENT)) {
            for (const { path } of entries) {
                expect(TAB_CONFIG_KEYS[tabId]).toContain(path[0]);
                expect(path.reduce((o, k) => o?.[k], defaults)).toBeDefined();
            }
        }
    });

    it('resets settings but keeps user content unless asked', () => {
        const cfg = createDefaultConfig();
        cfg.scripts.library = [{ id: 'a' }, { id: 'b' }];
        cfg.scripts.mvuCoexistence = true;
        const defaults = createDefaultConfig();
        expect(listUserContent(cfg, defaults, ['scripts'])).toEqual(['scripts (2)']);

        const kept = buildTabPatch(cfg, defaults, ['scripts']);
        expect(kept.scripts.mvuCoexistence).toBe(false);
        expect(kept.scripts.library).toHaveLength(2);
        expect(buildTabPatch(cfg, defaults, ['scripts'], { replaceContent: true }).scripts.library).toEqual([]);
        expect(cfg.scripts.mvuCoexistence).toBe(true);
    });

    it('does not list untouched content', () => {
        expect(listUserContent(createDefaultConfig(), createDefaultConfig(), ALL_TABS)).toEqual([]);
    });

    it('drops settings that have no default', () => {
        const cfg = createDefaultConfig();
        cfg.classSystem.legacyFlag = true;
        expect(buildTabPatch(cfg, createDefaultConfig(), ['rpgCombat']).classSystem).not.toHaveProperty('legacyFlag');
    });

    it('keeps the active ruleset unless switching is requested or its schema is deleted', () => {
        const cfg = createDefaultConfig();
        cfg.rpg = { ...cfg.rpg, rulesetId: 'mine', customSchemas: { mine: { id: 'mine', name: 'Mine' } } };
        const defaults = createDefaultConfig();
        expect(getRulesetChange(cfg, defaults, ['rpgCombat'])).toMatchObject({ fromName: 'Mine', to: 'dnd_lite', forcedByReplace: true });
        expect(getRulesetChange(cfg, defaults, ['cyoa'])).toBeNull();

        const id = (opts) => buildTabPatch(cfg, defaults, ['rpgCombat'], opts).rpg.rulesetId;
        expect(id()).toBe('mine');
        expect(id({ switchRuleset: true })).toBe('dnd_lite');
        expect(id({ replaceContent: true })).toBe('dnd_lite');
    });

    it('brings a custom ruleset along when switching to it from Global', () => {
        const target = createDefaultConfig();
        target.rpg.customSchemas = { mine: { id: 'mine' } };
        const global = createDefaultConfig();
        global.rpg = { ...global.rpg, rulesetId: 'shared', customSchemas: { shared: { id: 'shared' } } };
        const { rpg } = buildTabPatch(target, global, ['rpgCombat'], { switchRuleset: true });
        expect(rpg.rulesetId).toBe('shared');
        expect(Object.keys(rpg.customSchemas).sort()).toEqual(['mine', 'shared']);
    });
});

describe('resetTabs', () => {
    it('uses the active blueprint for dice and token budget', () => {
        updateScopedConfig('blueprints', CHAR, t => Object.assign(t, applyBlueprintToConfig(t, 'full_rpg')));
        updateScopedConfig('xray', CHAR, t => { t.tokenBudget = 300; });
        updateScopedConfig('rpgCombat', CHAR, t => { t.diceStrictness = 'off'; });
        resetTabs(['xray', 'rpgCombat'], CHAR);
        expect(getEffectiveConfig(CHAR)).toMatchObject({ blueprintId: 'full_rpg', tokenBudget: 2600, diceStrictness: 'full' });
    });

    it('touches only the reset tab, in its own scope, and can be undone', () => {
        setTabScope('cyoa', 'character', CHAR);
        updateScopedConfig('cyoa', CHAR, t => { t.cyoa.slots = []; });
        updateScopedConfig('mapsVisuals', CHAR, t => { t.visuals.everyNTurns = 9; });
        getSettingsRoot().globalConfig.cyoa.keepLastTurns = 11;
        const before = snapshot();

        const undo = resetTabs(['cyoa'], CHAR);
        const root = getSettingsRoot();
        expect(root.charConfigs[CHAR].cyoa).toEqual(createDefaultConfig().cyoa);
        expect(root.globalConfig).toEqual(before.globalConfig);

        undo();
        expect(snapshot()).toEqual(before);
    });

    it('undoes a full reset across mixed scopes', () => {
        setTabScope('rpgCombat', 'character', CHAR);
        updateScopedConfig('rpgCombat', CHAR, t => { t.diceStrictness = 'full'; t.combat.gridSize = 20; });
        updateScopedConfig('blueprints', CHAR, t => { t.modules.combat = true; });
        getSettingsRoot().portableNpcLibrary.push({ name: 'Mira' });
        const before = snapshot();

        const undo = resetTabs(ALL_TABS, CHAR);
        const root = getSettingsRoot();
        expect(root.globalConfig).toEqual(createDefaultConfig('lite_rp'));
        expect(root.charConfigs[CHAR].combat.gridSize).toBe(10);
        expect(root.charConfigs[CHAR].diceStrictness).toBe('off');
        expect(root.portableNpcLibrary).toHaveLength(1);

        undo();
        expect(snapshot()).toEqual(before);
    });

    it('supports independent Option 1A scoping for workers vs decisions', () => {
        // workers stays global; decisions is character-scoped
        setTabScope('decisions', 'character', CHAR);
        updateScopedConfig('workers', CHAR, t => {
            t.decisions.endpointUrl = 'https://global.example/v1/decisions';
            t.decisions.apiKey = 'sk-global';
            t.decisions.model = 'global/model';
        });
        updateScopedConfig('decisions', CHAR, t => {
            t.decisions.enabled = true;
            t.decisions.endpointUrl = 'https://stale-char.example/v1/decisions';
            t.decisions.apiKey = 'sk-stale-char';
            t.decisions.customList = [{ id: 'oath', name: 'Oath', instructions: 'Broken?' }];
        });

        const eff = getEffectiveConfig(CHAR);
        expect(eff.decisions.endpointUrl).toBe('https://global.example/v1/decisions');
        expect(eff.decisions.apiKey).toBe('sk-global');
        expect(eff.decisions.model).toBe('global/model');
        expect(eff.decisions.enabled).toBe(true);
        expect(eff.decisions.customList).toHaveLength(1);

        // Reverse: workers character-scoped; decisions global
        setTabScope('workers', 'character', CHAR);
        setTabScope('decisions', 'global', CHAR);
        updateScopedConfig('workers', CHAR, t => { t.decisions.model = 'char/model'; });
        updateScopedConfig('decisions', CHAR, t => { t.decisions.enabled = false; });

        const effRev = getEffectiveConfig(CHAR);
        expect(effRev.decisions.model).toBe('char/model');
        expect(effRev.decisions.enabled).toBe(false);
    });

    it('resets workers and decisions without clobbering each other, and preserves lorebook user content', () => {
        updateScopedConfig('workers', CHAR, t => {
            t.decisions.apiKey = 'sk-keep';
            t.decisions.model = 'custom/model';
            t.decisions.enabled = true;
            t.decisions.customList = [{ id: 'w1', name: 'W1', instructions: 'Check' }];
        });
        updateScopedConfig('lorebook', CHAR, t => {
            t.lorebook.campaignPrefix = 'MyCamp';
            t.lorebook.managedBooks = ['BookA'];
            t.lorebook.stickyTurns = 9;
        });

        resetTabs(['workers'], CHAR);
        let eff = getEffectiveConfig(CHAR);
        expect(eff.decisions.apiKey).toBe('sk-keep');
        expect(eff.decisions.model).toBe('liquid/d1.2');
        expect(eff.decisions.enabled).toBe(true);
        expect(eff.decisions.customList).toHaveLength(1);

        resetTabs(['decisions'], CHAR);
        eff = getEffectiveConfig(CHAR);
        expect(eff.decisions.apiKey).toBe('sk-keep');
        expect(eff.decisions.enabled).toBe(false);
        expect(eff.decisions.customList).toHaveLength(1);

        resetTabs(['lorebook'], CHAR);
        eff = getEffectiveConfig(CHAR);
        expect(eff.lorebook.campaignPrefix).toBe('MyCamp');
        expect(eff.lorebook.managedBooks).toEqual(['BookA']);
        expect(eff.lorebook.stickyTurns).toBe(3);

        resetTabs(['lorebook'], CHAR, { replaceContent: true });
        eff = getEffectiveConfig(CHAR);
        expect(eff.lorebook.campaignPrefix).toBe('');
        expect(eff.lorebook.managedBooks).toEqual([]);
    });

    it('copies a tab from Global without changing Global', () => {
        setTabScope('appearance', 'character', CHAR);
        updateScopedConfig('appearance', CHAR, t => { t.ui.showHud = false; });
        getSettingsRoot().globalConfig.ui.accentColor = '#112233';
        const global = snapshot().globalConfig;
        resetTabs(['appearance'], CHAR, { from: 'global' });
        expect(getEffectiveConfig(CHAR).ui).toEqual(global.ui);
        expect(getSettingsRoot().globalConfig).toEqual(global);
    });
});

describe('undoing a ruleset switch', () => {
    it('brings back the points the switch cleared on the chat sheet', () => {
        const pool = { id: 'attr', label: 'Points', target: 'attributes', perLevel: '1', cost: '1' };
        const schema = (id) => ({ ...RULESET_PACKS.dnd_lite, id, name: id, progression: { enabled: true, pools: [pool] } });
        setTabScope('rpgCombat', 'character', CHAR);
        updateScopedConfig('rpgCombat', CHAR, t => { t.rpg = { ...t.rpg, rulesetId: 'mine', customSchemas: { mine: schema('mine') } }; });
        const root = getSettingsRoot();
        root.globalConfig.rpg = { ...root.globalConfig.rpg, rulesetId: 'shared', customSchemas: { shared: schema('shared') } };

        const meta = {};
        const store = createStateStore({
            adapter: {
                getChat: () => [], getMeta: () => meta, saveMeta: () => {}, saveChat: () => {}, getUserNames: () => ['Alex'],
                applyContext: () => ({ config: getEffectiveConfig(CHAR) }),
            },
        });
        store.registerModule('rpgSheet', rpgSheetModule);
        // Same sync the host runs on every UI refresh.
        const refreshAllUi = () => {
            const { rpg } = getEffectiveConfig(CHAR);
            const live = getRuleset(rpg.rulesetId, rpg.customSchemas);
            if (progressionSnapshotOutdated(store.getState('rpgSheet'), live)) {
                store.recordUserEdit('rpgSheet', { delta: { applySchema: live } });
            }
        };
        const points = () => store.getState('rpgSheet').pc.progression.pools.attr?.unspent || 0;

        refreshAllUi();
        store.recordUserEdit('rpgSheet', { delta: { grantPoints: [{ target: 'pc', pool: 'attr', amount: 5 }] } });
        const granted = points();
        expect(granted).toBeGreaterThan(0);

        const undo = applyReset({ store, refreshAllUi }, ['rpgCombat'], CHAR, { from: 'global', switchRuleset: true });
        expect(store.getState('rpgSheet').rulesetId).toBe('shared');
        expect(points()).toBe(0);

        undo();
        expect(getEffectiveConfig(CHAR).rpg.rulesetId).toBe('mine');
        expect(store.getState('rpgSheet').rulesetId).toBe('mine');
        expect(points()).toBe(granted);
    });
});
