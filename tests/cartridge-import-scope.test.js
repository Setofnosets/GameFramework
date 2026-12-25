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

import { importCartridgeSettings } from '../src/host/cartridge-import.js';
import {
    applyImport,
    getEffectiveConfig,
    getSettingsRoot,
    getTabScope,
    resetTabs,
    setTabScope,
    updateScopedConfig,
} from '../src/host/storage.js';
import { MY_SUCCUBUS_COMPANION_CARTRIDGE as CART } from '../src/core/scripting/succubus-companion-script.js';

const A = 'char::succubus.png';
const B = 'char::other.png';
const GENRE = 'domestic fantasy companion-sim';
const copy = (v) => JSON.parse(JSON.stringify(v));
const genre = (key) => getEffectiveConfig(key).writingCraft.storyConfig.genre;
const importCart = (where, key = A, payload = CART.payload) => importCartridgeSettings(payload, Object.keys(payload), key, where);

beforeEach(() => { delete host.extension_settings.game_framework; });

describe('cartridge import for this character only', () => {
    it('leaves Global, the shared scopes and other cards unchanged', () => {
        const before = copy(getSettingsRoot());
        const otherBefore = getEffectiveConfig(B);
        importCart('character');

        const root = getSettingsRoot();
        expect(root.globalConfig).toEqual(before.globalConfig);
        expect(root.tabScopes).toEqual(before.tabScopes);
        expect(getEffectiveConfig(B)).toEqual(otherBefore);

        const cfg = getEffectiveConfig(A);
        expect(cfg.writingCraft.storyConfig.genre).toBe(GENRE);
        expect(cfg.modules.scripting).toBe(true);
        expect(cfg.diceStrictness).toBe('off');
        expect(cfg.customTrackers.maxTemporary).toBe(3);
        expect(cfg.scripts.library.map(s => s.id)).toEqual([CART.payload.scripts.library[0].id]);
        expect(getTabScope('writing', A)).toBe('character');
        expect(getTabScope('writing', B)).toBe('global');
    });

    it('is not copied to a card whose tab is switched to This Character later', () => {
        importCart('character');
        setTabScope('writing', 'character', B);
        expect(genre(B)).toBe('');
        expect(getSettingsRoot().charConfigs[B].scripts.library).toEqual([]);
    });

    it('does not bring back old settings saved for another card', () => {
        const root = getSettingsRoot();
        root.charConfigs[B] = copy(root.globalConfig);
        root.charConfigs[B].writingCraft.storyConfig.genre = 'old';
        importCart('character');
        expect(genre(B)).toBe('');
    });

    it('starts from the settings in use and keeps older values of this card aside', () => {
        const root = getSettingsRoot();
        root.charConfigs[A] = copy(root.globalConfig);
        root.charConfigs[A].bonds = { ...root.charConfigs[A].bonds, marker: 'old' };
        root.charConfigs[A].scripts.library = [{ id: 'old_script' }];
        root.globalConfig.scripts.library = [{ id: 'in_use' }];

        importCart('character');
        expect(getEffectiveConfig(A).bonds).toEqual(root.globalConfig.bonds);
        expect(getEffectiveConfig(A).scripts.library.map(s => s.id)).toEqual(['in_use', CART.payload.scripts.library[0].id]);
        expect(root.replacedCharConfigs[A].trackers.bonds.marker).toBe('old');
        expect(root.replacedCharConfigs[A].scripts.scripts.library).toEqual([{ id: 'old_script' }]);
    });

    it('stays with the card when another card switches the shared scope back to Global', () => {
        setTabScope('writing', 'character', A);
        importCart('character');
        setTabScope('writing', 'global', B);
        expect(genre(A)).toBe(GENRE);
        expect(genre(B)).toBe('');
    });

    it('sends keys to the tab that owns them, so NPC and CYOA settings take effect', () => {
        importCart('character', A, {
            trackers: { npcs: { marker: 1 } },
            writing: { cyoa: { targetCount: 6 } },
            rpgCombat: { lorebook: { campaignPrefix: 'X' } },
            blueprints: { tokenBudget: 1234 },
        });
        const cfg = getEffectiveConfig(A);
        expect(cfg.npcs.marker).toBe(1);
        expect(cfg.cyoa.targetCount).toBe(6);
        expect(cfg.lorebook).toEqual({ ...getSettingsRoot().globalConfig.lorebook, campaignPrefix: 'X' });
        expect(cfg.tokenBudget).toBe(1234);
        expect(getSettingsRoot().globalConfig.tokenBudget).not.toBe(1234);
    });

    it('imports decision rules without touching the connection or API key', () => {
        getSettingsRoot().globalConfig.decisions.apiKey = 'mine';
        importCart('character', A, { decisions: { enabled: true, apiKey: '', customList: [{ id: 'x' }] } });
        expect(getEffectiveConfig(A).decisions).toMatchObject({ enabled: true, apiKey: 'mine', customList: [{ id: 'x' }] });
        expect(getSettingsRoot().globalConfig.decisions.enabled).toBe(false);
    });
});

describe('cartridge import for all characters', () => {
    it('writes to Global when chosen', () => {
        importCart('global');
        expect(getSettingsRoot().globalConfig.writingCraft.storyConfig.genre).toBe(GENRE);
        expect(getSettingsRoot().charConfigs).toEqual({});
        expect(genre(B)).toBe(GENRE);
    });

    it('also reaches the open card when it has its own settings, without sharing objects', () => {
        importCart('character', A, { writing: { writingCraft: { storyConfig: { genre: 'first' } } } });
        importCart('global');
        expect(genre(A)).toBe(GENRE);
        const root = getSettingsRoot();
        expect(root.charConfigs[A].writingCraft).not.toBe(root.globalConfig.writingCraft);
        expect(root.globalConfig.writingCraft).not.toBe(CART.payload.writing.writingCraft);
    });

    it('is the only choice when no card is open', () => {
        importCart('character', 'default');
        expect(genre('default')).toBe(GENRE);
        expect(getSettingsRoot().charTabScopes).toEqual({});
    });
});

describe('tabs one card keeps for itself', () => {
    const setGenre = (key, value) => updateScopedConfig('writing', key, t => { t.writingCraft.storyConfig.genre = value; });

    it('takes later edits and resets on that card only', () => {
        applyImport('writing', A, 'character', t => { t.writingCraft.storyConfig.genre = 'noir'; });
        setGenre(A, 'western');
        setGenre(B, 'shared');
        expect([genre(A), genre(B)]).toEqual(['western', 'shared']);
        resetTabs(['writing'], A);
        expect([genre(A), genre(B)]).toEqual(['', 'shared']);
    });

    it('goes back to Global from the scope dropdown', () => {
        applyImport('writing', A, 'character', t => { t.writingCraft.storyConfig.genre = 'noir'; });
        setTabScope('writing', 'global', A);
        expect(getTabScope('writing', A)).toBe('global');
        expect(genre(A)).toBe('');
        expect(getSettingsRoot().charConfigs[A].writingCraft.storyConfig.genre).toBe('noir');
    });
});
