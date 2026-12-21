import { describe, it, expect, vi, beforeEach } from 'vitest';

const stMocks = vi.hoisted(() => ({
    sendDecisionsRequest: vi.fn(),
    sendLlmRequest: vi.fn(),
    executeSlashCommandsWithOptions: vi.fn(async () => ({ pipe: '/img/scene.png' })),
    meta: {},
    chatId: 'settings-imp-chat',
    world_names: [],
    deleteWorldInfo: vi.fn(async () => true),
    loadWorldInfo: vi.fn(async () => null),
    saveWorldInfo: vi.fn(async () => true),
    createNewWorldInfo: vi.fn(async () => true),
    createWorldInfoEntry: vi.fn(() => ({})),
    listeners: new Map(),
    loadSelectedLorebookEntries: vi.fn(async () => []),
}));

vi.mock('../src/host/st.js', () => ({
    getContext: () => ({
        chatId: stMocks.chatId,
        chat: [],
        name1: 'Alex',
        chatMetadata: stMocks.meta,
        characters: [{ name: 'HeroCard' }],
        characterId: 0,
        executeSlashCommandsWithOptions: stMocks.executeSlashCommandsWithOptions,
    }),
    getActiveCharacterIdentity: () => 'char::HeroCard.png',
    claimInternalPrompt: () => false,
    extension_settings: {},
    saveSettingsDebounced: vi.fn(),
    saveMetadataDebounced: vi.fn(),
    saveChat: vi.fn(),
    getRequestHeaders: () => ({}),
    event_types: {
        CHAT_COMPLETION_PROMPT_READY: 'chat_completion_prompt_ready',
        MESSAGE_RECEIVED: 'message_received',
        GENERATION_STARTED: 'generation_started',
        GENERATION_ENDED: 'generation_ended',
        MESSAGE_SWIPED: 'message_swiped',
        MESSAGE_SWIPE_DELETED: 'message_swipe_deleted',
        MESSAGE_DELETED: 'message_deleted',
        MESSAGE_EDITED: 'message_edited',
        CHAT_CHANGED: 'chat_changed',
        CHAT_CREATED: 'chat_created',
        CHAT_DELETED: 'chat_deleted',
        GROUP_CHAT_CREATED: 'group_chat_created',
        GROUP_CHAT_DELETED: 'group_chat_deleted',
    },
    eventSource: {
        on: (evt, fn) => {
            const arr = stMocks.listeners.get(evt) || [];
            arr.push(fn);
            stMocks.listeners.set(evt, arr);
        },
        emit: async (evt, ...args) => {
            for (const fn of stMocks.listeners.get(evt) || []) {
                await fn(...args);
            }
        },
    },
    sendDecisionsRequest: stMocks.sendDecisionsRequest,
    sendLlmRequest: stMocks.sendLlmRequest,
    world_names: stMocks.world_names,
    worldInfoModule: {},
    chat_metadata: stMocks.meta,
    loadWorldInfo: stMocks.loadWorldInfo,
    saveWorldInfo: stMocks.saveWorldInfo,
    createNewWorldInfo: stMocks.createNewWorldInfo,
    createWorldInfoEntry: stMocks.createWorldInfoEntry,
    deleteWorldInfo: stMocks.deleteWorldInfo,
    ToolManager: { registerFunctionTool: vi.fn(), unregisterFunctionTool: vi.fn() },
    name1: 'Alex',
}));

vi.mock('../src/host/class-compiler.js', () => ({
    loadSelectedLorebookEntries: stMocks.loadSelectedLorebookEntries,
}));

import { createDefaultConfig } from '../src/core/config/blueprints.js';
import { DEFAULT_LOREBOOK_CONFIG, mergeLorebookConfig, applyLorebookStrategyPreset } from '../src/core/lorebook/schema.js';
import { composePromptZones } from '../src/core/prompt/composer.js';
import { buildPreTurnDecisionQuestions } from '../src/core/decisions/decisions.js';
import { createDecisionsController } from '../src/host/decisions-agent.js';
import { createLorebookAgentController } from '../src/host/lorebook-agent.js';
import { createGameFrameworkRuntime } from '../src/host/lifecycle.js';
import { updateScopedConfig, getSettingsRoot } from '../src/host/storage.js';
import { buildCyoaDirective } from '../src/core/prompt/cyoa.js';
import { compileSkillWithAi } from '../src/host/skill-compiler.js';
import { createVisualsController } from '../src/host/visuals.js';

beforeEach(() => {
    stMocks.sendDecisionsRequest.mockReset();
    stMocks.sendLlmRequest.mockReset();
    stMocks.executeSlashCommandsWithOptions.mockClear();
    stMocks.loadSelectedLorebookEntries.mockClear();
    stMocks.deleteWorldInfo.mockReset();
    stMocks.deleteWorldInfo.mockImplementation(async () => true);
    stMocks.world_names.length = 0;
    stMocks.listeners.clear();
    stMocks.chatId = 'settings-imp-chat';
    for (const k of Object.keys(stMocks.meta)) delete stMocks.meta[k];
    const root = getSettingsRoot();
    root.globalConfig = createDefaultConfig('full_rpg');
    root.charConfigs = {};
    root.tabScopes = {};
});

describe('Lorebook Strategy Presets & Zero-API Enforcement', () => {
    it('harmonizes maxLoreTokens default and sets coherent flags per strategy', () => {
        expect(DEFAULT_LOREBOOK_CONFIG.maxLoreTokens).toBe(1200);
        expect(DEFAULT_LOREBOOK_CONFIG).not.toHaveProperty('mode');
        expect(DEFAULT_LOREBOOK_CONFIG.folderThreshold).toBe(0.5);

        expect(applyLorebookStrategyPreset({}, 'hybrid_expansion')).toMatchObject({
            strategy: 'hybrid_expansion',
            decisionsExpansionEnabled: true,
            ambiguityRerankEnabled: true,
            narratorToolsEnabled: false,
        });
        expect(applyLorebookStrategyPreset({}, 'bm25_graph')).toMatchObject({
            strategy: 'bm25_graph',
            decisionsExpansionEnabled: false,
            ambiguityRerankEnabled: false,
            narratorToolsEnabled: false,
        });
        expect(applyLorebookStrategyPreset({}, 'full_stack')).toMatchObject({
            strategy: 'full_stack',
            decisionsExpansionEnabled: true,
            ambiguityRerankEnabled: true,
            narratorToolsEnabled: true,
        });
        expect(applyLorebookStrategyPreset({}, 'legacy')).toMatchObject({
            strategy: 'legacy',
            decisionsExpansionEnabled: false,
            ambiguityRerankEnabled: false,
            narratorToolsEnabled: false,
        });
    });

    it('emits zero pre-turn lorebook questions and skips ambiguity rerank in bm25_graph mode', async () => {
        const cfg = createDefaultConfig('full_rpg');
        cfg.decisions.enabled = true;
        cfg.lorebook = {
            ...cfg.lorebook,
            strategy: 'bm25_graph',
            decisionsExpansionEnabled: true,
            ambiguityRerankEnabled: true,
            taxonomyEnabled: true,
        };

        const built = buildPreTurnDecisionQuestions({
            config: cfg,
            state: { world: { location: 'Keep', cast: {} } },
            loreEntries: [{ id: 'B::1', title: 'Dragon', keys: ['dragon'], content: 'Fire breathing.' }],
            loreFolders: [{ id: 'f1', label: 'Bestiary', topKeys: ['dragon'] }],
            loreCandidateOverride: [{ id: 'B::1', title: 'Dragon', keys: ['dragon'], content: 'Fire breathing.' }],
        });

        expect(Object.keys(built.questions).filter(k => k.startsWith('lore'))).toEqual([]);

        const dec = createDecisionsController({
            store: { getState: () => ({}), getAllState: () => ({}), recordUserEdit: vi.fn() },
            getConfig: () => cfg,
        });
        const rerank = await dec.runLoreAmbiguityRerank({
            candidates: [
                { id: 'B::1', title: 'A', content: 'x' },
                { id: 'B::2', title: 'B', content: 'y' },
            ],
        });
        expect(rerank.skipped).toBe(true);
        expect(stMocks.sendDecisionsRequest).not.toHaveBeenCalled();
    });
});

describe('CYOA Directive Filtering & Prefix Slot Support', () => {
    it('omits decision-triggered slots when no override is supplied and renders PREFIX slots', () => {
        const text = buildCyoaDirective({
            slots: [
                { type: 'NORMAL', label: 'Talk', mode: 'pinned' },
                { type: 'PREFIX', label: 'Whisper', prefix: '[Whisper] ', mode: 'pinned' },
                { type: 'NARRATIVE', label: 'Sneak Away', mode: 'decision', trigger: 'stealth' },
            ],
        });
        expect(text).toContain('exactly 2');
        expect(text).toContain('[NORMAL] Talk');
        expect(text).toContain('Start with "[Whisper] "');
        expect(text).not.toContain('Sneak Away');
    });
});

describe('Skill Compiler Lorebooks Grounding', () => {
    it('forwards lorebooksEnabled=false to loadSelectedLorebookEntries', async () => {
        stMocks.sendLlmRequest.mockResolvedValueOnce(JSON.stringify({ name: 'Slash', intent: 'attack', mechanics: '1d6' }));
        await compileSkillWithAi({
            skillName: 'Slash',
            lorebookFilter: ['WorldBook'],
            lorebooksEnabled: false,
        });
        expect(stMocks.loadSelectedLorebookEntries).toHaveBeenCalledWith(['WorldBook'], false);
    });
});

describe('Visuals Auto-Trigger', () => {
    it('respects manual, on_change, and every_n trigger modes', async () => {
        let cfg = { visuals: { autoTrigger: 'manual', everyNTurns: 2, sdQuiet: true } };
        const store = {
            getState: (m) => (m === 'world' ? { location: 'Tavern', time: 'Day 1, 08:00 AM', cast: {} } : { records: {} }),
            recordUserEdit: vi.fn(),
        };
        const visuals = createVisualsController({ store, getConfig: () => cfg, onUpdated: vi.fn() });

        expect(await visuals.maybeAutoGenerateScene(2)).toBeNull();
        expect(stMocks.executeSlashCommandsWithOptions).not.toHaveBeenCalled();

        cfg = { visuals: { autoTrigger: 'on_change', everyNTurns: 2, sdQuiet: true } };
        const r1 = await visuals.maybeAutoGenerateScene(1);
        expect(r1?.ok).toBe(true);
        expect(stMocks.executeSlashCommandsWithOptions).toHaveBeenCalledTimes(1);
        // Same fingerprint -> skipped
        expect(await visuals.maybeAutoGenerateScene(2)).toBeNull();
        expect(stMocks.executeSlashCommandsWithOptions).toHaveBeenCalledTimes(1);

        // Reset fingerprint and test every_n
        stMocks.meta.gf_scene_view.lastFingerprint = '';
        cfg = { visuals: { autoTrigger: 'every_n', everyNTurns: 2, sdQuiet: true } };
        expect(await visuals.maybeAutoGenerateScene(1)).toBeNull();
        expect(stMocks.executeSlashCommandsWithOptions).toHaveBeenCalledTimes(1);
        const r2 = await visuals.maybeAutoGenerateScene(2);
        expect(r2?.ok).toBe(true);
        expect(stMocks.executeSlashCommandsWithOptions).toHaveBeenCalledTimes(2);
    });
});

describe('Uncapped Smart Context Budget Ceiling', () => {
    it('respects custom high tokenBudget values (16000 / 32000) without capping at 4000', () => {
        const cfg = createDefaultConfig('full_rpg');
        cfg.tokenBudget = 16000;
        const out16 = composePromptZones({ config: cfg, state: {}, modules: {} });
        expect(out16.xray.budget).toBe(16000);

        cfg.tokenBudget = 32000;
        const out32 = composePromptZones({ config: cfg, state: {}, modules: {} });
        expect(out32.xray.budget).toBe(32000);
    });
});

describe('Campaign Lorebook Cleanup on New Chat / Chat Delete', () => {
    it('defaults cleanupOnNewChat to off and preserves valid modes in mergeLorebookConfig', () => {
        expect(DEFAULT_LOREBOOK_CONFIG.cleanupOnNewChat).toBe('off');
        expect(mergeLorebookConfig({ cleanupOnNewChat: 'on_chat_delete' }).cleanupOnNewChat).toBe('on_chat_delete');
        expect(mergeLorebookConfig({ cleanupOnNewChat: 'on_new_chat' }).cleanupOnNewChat).toBe('on_new_chat');
    });

    it('deletes only GF_* campaign lorebooks and refuses external books', async () => {
        stMocks.world_names.push('GF_HeroCard_Chronicle', 'GF_HeroCard_NPCs', 'External_World_Lore');
        const ctrl = createLorebookAgentController({
            getConfig: () => createDefaultConfig('full_rpg'),
            onUpdated: vi.fn(),
        });

        expect(ctrl.getExistingCampaignBookNames()).toEqual(['GF_HeroCard_Chronicle', 'GF_HeroCard_NPCs']);

        const res = await ctrl.deleteCampaignBooks({
            bookNames: ['GF_HeroCard_Chronicle', 'External_World_Lore'],
        });
        expect(res).toEqual({ ok: true, deleted: ['GF_HeroCard_Chronicle'] });
        expect(stMocks.deleteWorldInfo).toHaveBeenCalledTimes(1);
        expect(stMocks.deleteWorldInfo).toHaveBeenCalledWith('GF_HeroCard_Chronicle');
        expect(stMocks.deleteWorldInfo).not.toHaveBeenCalledWith('External_World_Lore');

        stMocks.deleteWorldInfo.mockClear();
        stMocks.world_names.length = 0;
        const empty = await ctrl.deleteCampaignBooks();
        expect(empty).toEqual({ ok: true, deleted: [] });
        expect(stMocks.deleteWorldInfo).not.toHaveBeenCalled();
    });

    it('handles CHAT_CHANGED, CHAT_CREATED, and CHAT_DELETED according to cleanupOnNewChat mode', async () => {
        const hadWindow = 'window' in globalThis;
        const prevWindow = globalThis.window;
        if (!hadWindow) globalThis.window = {};
        try {
            const emit = async (evt, ...args) => {
                for (const fn of stMocks.listeners.get(evt) || []) {
                    await fn(...args);
                }
            };
            const runtime = createGameFrameworkRuntime();
            runtime.wireEvents();

            // 1. mode = 'off': never deletes
            stMocks.world_names.push('GF_HeroCard_Chronicle');
            updateScopedConfig('lorebook', runtime.getCharKey(), t => { t.lorebook.cleanupOnNewChat = 'off'; });
            stMocks.chatId = 'chat-2';
            await emit('chat_changed', 'chat-2');
            await emit('chat_created');
            await emit('chat_deleted', 'settings-imp-chat');
            await new Promise(r => setTimeout(r, 0));
            expect(stMocks.deleteWorldInfo).not.toHaveBeenCalled();

            // 2. mode = 'on_chat_delete': ignores CHAT_CREATED and unrelated CHAT_DELETED; deletes when previous chat is deleted
            updateScopedConfig('lorebook', runtime.getCharKey(), t => { t.lorebook.cleanupOnNewChat = 'on_chat_delete'; });
            stMocks.chatId = 'chat-3';
            await emit('chat_changed', 'chat-3');
            await emit('chat_created');
            await new Promise(r => setTimeout(r, 0));
            expect(stMocks.deleteWorldInfo).not.toHaveBeenCalled();
            await emit('chat_deleted', 'some-other-archived-chat');
            await new Promise(r => setTimeout(r, 0));
            expect(stMocks.deleteWorldInfo).not.toHaveBeenCalled();
            await emit('chat_deleted', 'chat-2.jsonl');
            await new Promise(r => setTimeout(r, 10));
            expect(stMocks.deleteWorldInfo).toHaveBeenCalledWith('GF_HeroCard_Chronicle');

            // 3. mode = 'on_new_chat': deletes immediately on CHAT_CREATED
            stMocks.deleteWorldInfo.mockClear();
            updateScopedConfig('lorebook', runtime.getCharKey(), t => { t.lorebook.cleanupOnNewChat = 'on_new_chat'; });
            stMocks.chatId = 'chat-4';
            await emit('chat_changed', 'chat-4');
            await emit('chat_created');
            await new Promise(r => setTimeout(r, 10));
            expect(stMocks.deleteWorldInfo).toHaveBeenCalledWith('GF_HeroCard_Chronicle');
        } finally {
            if (!hadWindow) delete globalThis.window;
            else globalThis.window = prevWindow;
        }
    });
});
