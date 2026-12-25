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
    getTabTarget,
    hasOlderCardSettings,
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

/** A settings file from before scopes were per card, holding a config for one card. */
function saveOlderCard(key, change, tabScopes = {}) {
    const root = copy(getSettingsRoot());
    delete root.charTabScopes;
    delete root.cardsBeforeOwnScopes;
    root.tabScopes = tabScopes;
    root.charConfigs[key] = copy(root.globalConfig);
    change(root.charConfigs[key]);
    host.extension_settings.game_framework = root;
    return getSettingsRoot();
}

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
        expect(getTabTarget('writing', A)).toBe('character');
        expect(getTabTarget('writing', B)).toBe('global');
    });

    it('is not copied to a card whose tab is switched to This Character later', () => {
        importCart('character');
        setTabScope('writing', 'character', B);
        expect(genre(B)).toBe('');
        expect(getSettingsRoot().charConfigs[B].scripts.library).toEqual([]);
    });

    it('does not bring back old settings saved for another card', () => {
        saveOlderCard(B, c => { c.writingCraft.storyConfig.genre = 'old'; });
        importCart('character');
        expect(genre(B)).toBe('');
    });

    it('starts from the settings in use and keeps older values of this card aside', () => {
        const root = saveOlderCard(A, c => {
            c.bonds.marker = 'old';
            c.scripts.library = [{ id: 'old_script' }];
        });
        root.globalConfig.scripts.library = [{ id: 'in_use' }];

        importCart('character');
        expect(getEffectiveConfig(A).bonds).toEqual(root.globalConfig.bonds);
        expect(getEffectiveConfig(A).scripts.library.map(s => s.id)).toEqual(['in_use', CART.payload.scripts.library[0].id]);
        expect(root.replacedCharConfigs[A].trackers.bonds.marker).toBe('old');
        expect(root.replacedCharConfigs[A].scripts.scripts.library).toEqual([{ id: 'old_script' }]);
    });

    it('stays with the card when another card goes back to Global', () => {
        getSettingsRoot().tabScopes.writing = 'character';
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

    it('switches scope for the open card only', () => {
        saveOlderCard(B, c => { c.writingCraft.storyConfig.genre = 'old'; });
        setTabScope('writing', 'character', A);
        setGenre(A, 'noir');
        expect([genre(A), genre(B)]).toEqual(['noir', '']);
        expect(getSettingsRoot().tabScopes).toEqual({});
    });

    it('brings the card\'s settings back after a trip to Global, without asking', () => {
        setTabScope('writing', 'character', A);
        setGenre(A, 'noir');
        setTabScope('writing', 'global', A);
        expect([genre(A), getTabTarget('writing', A)]).toEqual(['', 'global']);
        expect(hasOlderCardSettings('writing', A)).toBe(false);
        setTabScope('writing', 'character', A);
        expect(genre(A)).toBe('noir');
    });

    it('starts a tab from Global as it is now, not from the copy made with another tab', () => {
        setTabScope('trackers', 'character', A);
        setGenre(A, 'current');
        expect(hasOlderCardSettings('writing', A)).toBe(false);
        setTabScope('writing', 'character', A);
        expect(genre(A)).toBe('current');
        expect(getSettingsRoot().replacedCharConfigs).toBeUndefined();
    });

    it('asks about older settings and can use either set', () => {
        const older = c => { c.writingCraft.storyConfig.genre = 'old'; };
        saveOlderCard(A, older);
        expect(hasOlderCardSettings('writing', A)).toBe(true);
        expect(hasOlderCardSettings('cyoa', A)).toBe(false);
        setTabScope('writing', 'character', A, { useOlder: true });
        expect(genre(A)).toBe('old');

        delete host.extension_settings.game_framework;
        saveOlderCard(A, older);
        setTabScope('writing', 'character', A);
        expect(genre(A)).toBe('');
        expect(getSettingsRoot().replacedCharConfigs[A].writing.writingCraft.storyConfig.genre).toBe('old');
    });

    it('keeps older shared scopes working until a card sets its own', () => {
        saveOlderCard(A, c => { c.writingCraft.storyConfig.genre = 'mine'; }, { writing: 'character' });
        expect(genre(A)).toBe('mine');
        setTabScope('writing', 'global', B);
        expect(genre(A)).toBe('mine');
        setTabScope('writing', 'global', A);
        expect(genre(A)).toBe('');
        setTabScope('writing', 'character', A);
        expect(genre(A)).toBe('mine');
    });

    it('keeps the connection settings when only Decisions gets its own', () => {
        getSettingsRoot().globalConfig.decisions.apiKey = 'mine';
        setTabScope('decisions', 'character', A);
        expect(getSettingsRoot().charConfigs[A].decisions).toEqual(getSettingsRoot().globalConfig.decisions);
    });

    it('does nothing without a card', () => {
        setTabScope('writing', 'character', 'default');
        expect(getTabTarget('writing', 'default')).toBe('global');
        expect(getSettingsRoot().charTabScopes).toEqual({});
    });
});
