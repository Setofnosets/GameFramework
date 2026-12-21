import { describe, it, expect, vi, beforeEach } from 'vitest';

const stMocks = vi.hoisted(() => ({
    chat: [
        { is_user: false, mes: 'Mist curls around the Iron Citadel gatehouse.' },
        { is_user: true, mes: 'I ask the archivist about the blood tax oath.' },
    ],
    registeredTools: new Map(),
    sendDecisionsRequest: vi.fn(),
    sendLlmRequest: vi.fn(),
}));

vi.mock('../src/host/st.js', () => ({
    getContext: () => ({ chatId: 'lore-dec-chat-1', chat: stMocks.chat, name1: 'Kael' }),
    sendDecisionsRequest: stMocks.sendDecisionsRequest,
    sendLlmRequest: stMocks.sendLlmRequest,
    name1: 'Kael',
    ToolManager: {
        registerFunctionTool: vi.fn((def) => { stMocks.registeredTools.set(def.name, def); }),
        unregisterFunctionTool: vi.fn((name) => { stMocks.registeredTools.delete(name); }),
    },
}));

import { createDefaultConfig } from '../src/core/config/blueprints.js';
import {
    BUILT_IN_DECISIONS,
    createDefaultDecisionsConfig,
    mergeDecisionsConfig,
    buildPreTurnDecisionQuestions,
    applyPreTurnDecisionAnswers,
    buildLoreAmbiguityRerankQuestions,
    applyLoreAmbiguityRerankAnswers,
} from '../src/core/decisions/decisions.js';
import { createDecisionsController } from '../src/host/decisions-agent.js';
import { syncNativeTools } from '../src/host/tools.js';

function makeMemoryStore(initial = {}) {
    const states = {
        world: {
            location: 'Iron Citadel',
            time: 'Day 3, Dusk',
            arcPhase: 'investigation',
            cast: {
                mara: { name: 'Mara', presence: 'present' },
                ghost: { name: 'Offscreen Mage', presence: 'away' },
            },
        },
        npcs: { records: {}, ignoredNames: [], casting: null },
        rpgSheet: { pc: { name: 'Kael', hp: 20, maxHp: 20 }, party: {}, quests: [] },
        ...initial,
    };
    return {
        getState: (m) => states[m],
        getAllState: () => states,
        recordUserEdit: vi.fn(),
    };
}

function makeLoreEntries(count = 40) {
    return Array.from({ length: count }, (_, i) => ({
        id: `Book::${i + 1}`,
        title: `Lore Entry ${i + 1}`,
        keys: [`key_${i + 1}`, `tag_${i + 1}`],
        content: `Canonical lore content describing topic ${i + 1} in the realm.`,
        readOnly: true,
    }));
}

beforeEach(() => {
    stMocks.sendDecisionsRequest.mockReset();
    stMocks.sendLlmRequest.mockReset();
    stMocks.registeredTools.clear();
});

describe('Proposal E: Decisions O(1) Lorebook Query Expansion & Stage-1 Folder Routing', () => {
    it('registers lorebookExpansion in BUILT_IN_DECISIONS and default config', () => {
        expect(BUILT_IN_DECISIONS.lorebookExpansion).toMatchObject({
            id: 'lorebookExpansion',
            phase: 'pre_turn',
            type: 'multi_extract_text',
        });

        const def = createDefaultDecisionsConfig();
        expect(def.tasks.lorebookExpansion).toMatchObject({
            enabled: true,
        });
        expect(def.tasks.lorebookExpansion.entityInstructions).toMatch(/people|locations|factions/i);
        expect(def.tasks.lorebookExpansion.conceptInstructions).toMatch(/concepts|laws|magic/i);

        const merged = mergeDecisionsConfig({
            tasks: { lorebookExpansion: { enabled: false } },
        });
        expect(merged.tasks.lorebookExpansion.enabled).toBe(false);
        expect(merged.tasks.lorebookExpansion.entityInstructions).toBe(def.tasks.lorebookExpansion.entityInstructions);
    });

    it('emits only O(1) expansion questions in hybrid_expansion mode regardless of lorebook size', () => {
        const cfg = createDefaultConfig('full_rpg');
        cfg.decisions.enabled = true;
        cfg.lorebook = {
            ...cfg.lorebook,
            strategy: 'hybrid_expansion',
            decisionsExpansionEnabled: true,
        };

        const built = buildPreTurnDecisionQuestions({
            config: cfg,
            state: makeMemoryStore().getAllState(),
            loreEntries: makeLoreEntries(50),
            userText: 'I inquire about the sealed vaults.',
        });

        const keys = Object.keys(built.questions);
        expect(built.questions.lore__entities?.type).toBe('multi_extract_text');
        expect(built.questions.lore__concepts?.type).toBe('multi_extract_text');
        expect(keys.filter(k => /^lore__\d+$/.test(k))).toEqual([]);
    });

    it('suppresses lore__i when decisionsExpansionEnabled is explicitly true even without strategy', () => {
        const cfg = createDefaultConfig('full_rpg');
        cfg.decisions.enabled = true;
        cfg.lorebook = { decisionsExpansionEnabled: true };

        const built = buildPreTurnDecisionQuestions({
            config: cfg,
            state: makeMemoryStore().getAllState(),
            loreEntries: makeLoreEntries(10),
        });

        const keys = Object.keys(built.questions);
        expect(keys).toContain('lore__entities');
        expect(keys).toContain('lore__concepts');
        expect(keys.filter(k => /^lore__\d+$/.test(k))).toEqual([]);
    });

    it('scores lore__i when strategy is legacy/taxonomy, expansion disabled, or loreCandidateOverride is passed', () => {
        const cfg = createDefaultConfig('full_rpg');
        cfg.decisions.enabled = true;

        // Legacy strategy keeps lore__i
        cfg.lorebook = { strategy: 'legacy', decisionsExpansionEnabled: true };
        const legacy = buildPreTurnDecisionQuestions({
            config: cfg,
            state: makeMemoryStore().getAllState(),
            loreEntries: makeLoreEntries(5),
        });
        expect(Object.keys(legacy.questions).filter(k => /^lore__\d+$/.test(k)).length).toBe(5);

        // Expansion disabled skips lore__entities/concepts and falls back to lore__i
        cfg.lorebook = { strategy: 'hybrid_expansion', decisionsExpansionEnabled: false };
        const disabled = buildPreTurnDecisionQuestions({
            config: cfg,
            state: makeMemoryStore().getAllState(),
            loreEntries: makeLoreEntries(4),
        });
        expect(disabled.questions.lore__entities).toBeUndefined();
        expect(disabled.questions.lore__concepts).toBeUndefined();
        expect(Object.keys(disabled.questions).filter(k => /^lore__\d+$/.test(k)).length).toBe(4);

        // Override candidates score ONLY those exact entries even in hybrid_expansion mode
        cfg.lorebook = { strategy: 'hybrid_expansion', decisionsExpansionEnabled: true };
        const overrideList = [
            { id: 'Override::A', title: 'Alpha', keys: ['a'], content: 'Alpha text' },
            { id: 'Override::B', title: 'Beta', keys: ['b'], content: 'Beta text' },
        ];
        const overridden = buildPreTurnDecisionQuestions({
            config: cfg,
            state: makeMemoryStore().getAllState(),
            loreEntries: makeLoreEntries(30),
            loreCandidateOverride: overrideList,
        });
        expect(overridden.meta.loreMap).toEqual({
            lore__0: 'Override::A',
            lore__1: 'Override::B',
        });
        expect(overridden.questions.lore__entities?.type).toBe('multi_extract_text');
        expect(overridden.questions.lore__2).toBeUndefined();

        // Empty override emits zero lore__i
        const emptyOverride = buildPreTurnDecisionQuestions({
            config: cfg,
            state: makeMemoryStore().getAllState(),
            loreEntries: makeLoreEntries(10),
            loreCandidateOverride: [],
        });
        expect(Object.keys(emptyOverride.questions).filter(k => /^lore__\d+$/.test(k))).toEqual([]);
    });

    it('emits lore_folder__i only when taxonomyEnabled is true and parses expanded terms + top folders', () => {
        const cfg = createDefaultConfig('full_rpg');
        cfg.decisions.enabled = true;
        cfg.lorebook = {
            strategy: 'hybrid_expansion',
            taxonomyEnabled: true,
            maxFoldersOpen: 2,
            folderThreshold: 0.5,
        };
        const folders = [
            { id: 'f_factions', label: 'Factions', description: 'Guilds and houses', topKeys: ['guild', 'oath'] },
            { id: 'f_magic', label: 'Magic Laws', description: 'Runes and mana', topKeys: ['rune', 'sigil'] },
            { id: 'f_food', label: 'Cuisine', description: 'Taverns and feasts', topKeys: ['bread', 'ale'] },
            { id: 'f_history', label: 'History', description: 'Past wars', topKeys: ['siege'] },
        ];

        const built = buildPreTurnDecisionQuestions({
            config: cfg,
            state: makeMemoryStore().getAllState(),
            loreFolders: folders,
        });
        expect(Object.keys(built.meta.loreFolderMap)).toEqual([
            'lore_folder__0',
            'lore_folder__1',
            'lore_folder__2',
            'lore_folder__3',
        ]);
        expect(built.questions.lore_folder__0.instructions).toContain('Factions');
        expect(built.questions.lore_folder__0.instructions).toContain('guild, oath');

        const applied = applyPreTurnDecisionAnswers({
            config: cfg,
            meta: built.meta,
            answers: {
                lore__entities: { type: 'multi_extract_text', value: ['Iron Citadel', 'iron citadel', 'Archivist'] },
                lore__concepts: { type: 'multi_extract_text', value: 'blood tax, oath magic, blood tax' },
                lore_folder__0: { type: 'noul', noul: 0.88 },
                lore_folder__1: { type: 'noul', noul: 0.62 },
                lore_folder__2: { type: 'noul', noul: 0.14 },
                lore_folder__3: { type: 'noul', noul: 0.79 },
            },
        });

        expect(applied.expandedLoreEntities).toEqual(['Iron Citadel', 'Archivist']);
        expect(applied.expandedLoreConcepts).toEqual(['blood tax', 'oath magic']);
        // Top 2 by score: f_factions (0.88), f_history (0.79)
        expect(applied.openedLoreFolderIds).toEqual(['f_factions', 'f_history']);

        // Disabled taxonomy emits zero lore_folder__*
        cfg.lorebook.taxonomyEnabled = false;
        const noTax = buildPreTurnDecisionQuestions({
            config: cfg,
            state: makeMemoryStore().getAllState(),
            loreFolders: folders,
        });
        expect(Object.keys(noTax.meta.loreFolderMap)).toEqual([]);

        // Disabled lorebookAgent emits zero lore__*
        cfg.modules.lorebookAgent = false;
        const noMod = buildPreTurnDecisionQuestions({
            config: cfg,
            state: makeMemoryStore().getAllState(),
            loreEntries: makeLoreEntries(5),
            loreFolders: folders,
        });
        expect(Object.keys(noMod.questions).filter(k => k.startsWith('lore'))).toEqual([]);
    });

    it('handles refusals and missing answers gracefully in applyPreTurnDecisionAnswers', () => {
        const cfg = createDefaultConfig('full_rpg');
        cfg.decisions.enabled = true;
        const applied = applyPreTurnDecisionAnswers({
            config: cfg,
            meta: { loreFolderMap: { lore_folder__0: 'f1' } },
            answers: {
                lore__entities: { type: 'refusal', refused: true },
                lore__concepts: undefined,
                lore_folder__0: { type: 'refusal', refused: true },
            },
        });
        expect(applied.expandedLoreEntities).toEqual([]);
        expect(applied.expandedLoreConcepts).toEqual([]);
        expect(applied.openedLoreFolderIds).toEqual([]);
        expect(applied.activatedLoreIds).toEqual([]);
    });
});

describe('Proposal E Pass-2: Ambiguity Rerank', () => {
    it('caps candidates at 12, supports both raw entries and scored wrappers, and ranks passing IDs', () => {
        const cfg = createDefaultConfig('full_rpg');
        cfg.decisions.enabled = true;
        cfg.lorebook = { ambiguityRerankCap: 20 }; // should hard-cap at 12

        const candidates = makeLoreEntries(15).map((entry, idx) => (
            idx % 2 === 0 ? { entry, score: 1.5 - idx * 0.05 } : entry
        ));

        const built = buildLoreAmbiguityRerankQuestions({
            candidates,
            state: makeMemoryStore().getAllState(),
            recentText: 'Guards inspect the seal.',
            userText: 'Show the writ.',
            config: cfg,
        });

        expect(Object.keys(built.questions)).toHaveLength(12);
        expect(built.state.presentCast).toEqual(['Mara']); // excludes 'away'

        const answers = {
            rerank__0: { type: 'noul', noul: 0.42 },
            rerank__1: { type: 'noul', noul: 0.91 },
            rerank__2: { type: 'noul', noul: 0.65 },
            rerank__3: { type: 'refusal', refused: true },
        };
        const applied = applyLoreAmbiguityRerankAnswers({ answers, meta: built.meta, threshold: 0.6 });
        expect(applied.selectedIds).toEqual(['Book::2', 'Book::3']);
        expect(applied.ranked.map(r => r.id)).toEqual(['Book::2', 'Book::3', 'Book::1']);
        expect(applied.scores).toEqual({
            'Book::1': 0.42,
            'Book::2': 0.91,
            'Book::3': 0.65,
        });
    });
});

describe('Host Decisions Controller Lorebook Integration', () => {
    it('forwards loreFolders & loreCandidateOverride, records telemetry counts, and runs ambiguity rerank', async () => {
        const cfg = createDefaultConfig('full_rpg');
        cfg.decisions.enabled = true;
        cfg.decisions.mode = 'direct';
        cfg.decisions.apiKey = 'test-key';
        cfg.lorebook = {
            strategy: 'hybrid_expansion',
            taxonomyEnabled: true,
            decisionsExpansionEnabled: true,
            ambiguityRerankEnabled: true,
            ambiguityRerankCap: 8,
            maxFoldersOpen: 3,
        };

        const store = makeMemoryStore();
        const logs = [];
        const ctrl = createDecisionsController({
            store,
            getConfig: () => cfg,
            logPrompt: (job, msgs) => logs.push({ job, msgs }),
        });

        stMocks.sendDecisionsRequest.mockResolvedValueOnce({
            answers: {
                lore__entities: { type: 'multi_extract_text', value: ['Citadel', 'Mara'] },
                lore__concepts: { type: 'multi_extract_text', value: ['blood tax'] },
                lore_folder__0: { type: 'noul', noul: 0.85 },
                lore__0: { type: 'noul', noul: 0.92 },
            },
        });

        const pre = await ctrl.runPreTurnPass({
            userText: 'Ask Mara about the tax.',
            loreFolders: [{ id: 'f_law', label: 'Laws', topKeys: ['tax'] }],
            loreCandidateOverride: [{ id: 'Law::1', title: 'Blood Tax', keys: ['tax'], content: 'Yearly levy.' }],
        });

        expect(pre.ok).toBe(true);
        expect(pre.activatedLoreIds).toEqual(['Law::1']);
        expect(pre.expandedLoreEntities).toEqual(['Citadel', 'Mara']);
        expect(pre.expandedLoreConcepts).toEqual(['blood tax']);
        expect(pre.openedLoreFolderIds).toEqual(['f_law']);
        expect(ctrl.getLastTelemetry().preTurn).toMatchObject({
            activatedLoreCount: 1,
            expandedTermsCount: 3,
            openedFolderCount: 1,
        });

        // Rerank pass
        stMocks.sendDecisionsRequest.mockResolvedValueOnce({
            answers: {
                rerank__0: { type: 'noul', noul: 0.3 },
                rerank__1: { type: 'noul', noul: 0.87 },
            },
        });
        const rr = await ctrl.runLoreAmbiguityRerank({
            candidates: [
                { id: 'Book::10', title: 'Entry A', keys: ['a'], content: 'Content A' },
                { entry: { id: 'Book::11', title: 'Entry B', keys: ['b'], content: 'Content B' }, score: 0.7 },
            ],
            recentText: 'Standing before the archivist.',
            userText: 'Reveal the seal.',
        });
        expect(rr.ok).toBe(true);
        expect(rr.selectedIds).toEqual(['Book::11']);
        expect(logs.some(l => l.job === 'decisions_lore_rerank')).toBe(true);

        // Skips cleanly when disabled
        cfg.lorebook.ambiguityRerankEnabled = false;
        const skipped = await ctrl.runLoreAmbiguityRerank({
            candidates: [{ id: 'Book::10', title: 'Entry A', content: 'A' }],
        });
        expect(skipped).toMatchObject({ ok: true, skipped: true, selectedIds: [] });
        expect(stMocks.sendDecisionsRequest).toHaveBeenCalledTimes(2);
    });
});

describe('Proposal D: Narrator On-Demand Native Tools (SearchLorebook & ReadLoreEntry)', () => {
    function makeRuntime(cfg, lorebook) {
        return {
            store: makeMemoryStore(),
            getConfig: () => cfg,
            getActiveCombat: () => null,
            getActiveLewdCombat: () => null,
            getActiveScripts: () => [],
            lorebook,
        };
    }

    it('registers SearchLorebook and ReadLoreEntry only when lorebookAgent + narratorToolsEnabled + runtime.lorebook', () => {
        const cfg = createDefaultConfig('full_rpg');
        const lorebook = { searchLocal: vi.fn(), readAndPinEntries: vi.fn() };

        // Off by default
        syncNativeTools(makeRuntime(cfg, lorebook));
        expect(stMocks.registeredTools.has('SearchLorebook')).toBe(false);
        expect(stMocks.registeredTools.has('ReadLoreEntry')).toBe(false);

        // Missing runtime.lorebook
        cfg.lorebook.narratorToolsEnabled = true;
        syncNativeTools(makeRuntime(cfg, null));
        expect(stMocks.registeredTools.has('SearchLorebook')).toBe(false);
        expect(stMocks.registeredTools.has('ReadLoreEntry')).toBe(false);

        // Module disabled
        cfg.modules.lorebookAgent = false;
        syncNativeTools(makeRuntime(cfg, lorebook));
        expect(stMocks.registeredTools.has('SearchLorebook')).toBe(false);
        expect(stMocks.registeredTools.has('ReadLoreEntry')).toBe(false);

        // All enabled
        cfg.modules.lorebookAgent = true;
        syncNativeTools(makeRuntime(cfg, lorebook));
        expect(stMocks.registeredTools.has('SearchLorebook')).toBe(true);
        expect(stMocks.registeredTools.has('ReadLoreEntry')).toBe(true);

        // Unregisters cleanly when toggled off
        cfg.lorebook.narratorToolsEnabled = false;
        syncNativeTools(makeRuntime(cfg, lorebook));
        expect(stMocks.registeredTools.has('SearchLorebook')).toBe(false);
        expect(stMocks.registeredTools.has('ReadLoreEntry')).toBe(false);
    });

    it('SearchLorebook caps limit at 8, returns previews for >2 hits, and full text for <=2 exact hits', async () => {
        const cfg = createDefaultConfig('full_rpg');
        cfg.lorebook.narratorToolsEnabled = true;
        const searchLocal = vi.fn();
        const readAndPinEntries = vi.fn();
        syncNativeTools(makeRuntime(cfg, { searchLocal, readAndPinEntries }));

        const searchTool = stMocks.registeredTools.get('SearchLorebook');

        // >2 hits -> compact previews, limit clamped to 8
        searchLocal.mockResolvedValueOnce([
            { id: 'B::1', title: 'Guild One', preview: 'Assassins in the north.' },
            { id: 'B::2', title: 'Guild Two', summary: 'Merchants of the harbor.' },
            { id: 'B::3', title: 'Guild Three', content: 'Arcane scholars studying ley lines.' },
        ]);
        const listOut = await searchTool.action({ query: 'guild', category: 'factions', limit: 25 });
        expect(searchLocal).toHaveBeenCalledWith('guild', { category: 'factions', limit: 8 });
        expect(listOut).toContain('[B::1] Guild One: Assassins in the north.');
        expect(listOut).toContain('[B::2] Guild Two: Merchants of the harbor.');
        expect(listOut).toContain('[B::3] Guild Three: Arcane scholars studying ley lines.');

        // <=2 exact hits -> full text
        searchLocal.mockResolvedValueOnce([
            { id: 'B::9', title: 'Blood Tax', content: 'Every autumn the citadel levies one vial of oath-bound silver.', exact: true },
        ]);
        const exactOut = await searchTool.action({ query: 'blood tax' });
        expect(searchLocal).toHaveBeenLastCalledWith('blood tax', { category: '', limit: 5 });
        expect(exactOut).toContain('### Blood Tax [B::9]');
        expect(exactOut).toContain('Every autumn the citadel levies one vial of oath-bound silver.');

        // <=2 explicitly non-exact hits -> previews
        searchLocal.mockResolvedValueOnce([
            { id: 'B::10', title: 'Silver Mint', content: 'A very long lore block.', preview: 'Where coins are struck.', exact: false },
        ]);
        const previewOut = await searchTool.action({ query: 'silver' });
        expect(previewOut).toBe('- [B::10] Silver Mint: Where coins are struck.');

        // Empty results
        searchLocal.mockResolvedValueOnce([]);
        const emptyOut = await searchTool.action({ query: 'nonexistent' });
        expect(emptyOut).toContain('No matching lorebook entries');
    });

    it('ReadLoreEntry validates IDs, deduplicates, calls readAndPinEntries, and returns canonical text', async () => {
        const cfg = createDefaultConfig('full_rpg');
        cfg.lorebook.narratorToolsEnabled = true;
        const readAndPinEntries = vi.fn();
        syncNativeTools(makeRuntime(cfg, { searchLocal: vi.fn(), readAndPinEntries }));

        const readTool = stMocks.registeredTools.get('ReadLoreEntry');

        const errOut = await readTool.action({ ids: [] });
        expect(errOut).toContain('Error:');
        expect(readAndPinEntries).not.toHaveBeenCalled();

        readAndPinEntries.mockResolvedValueOnce([
            { id: 'B::9', title: 'Blood Tax', content: 'Full canonical law text.' },
            { entry: { id: 'B::12', title: 'Iron Citadel', content: 'Fortress built on basalt.' } },
        ]);
        const out = await readTool.action({ ids: ['B::9', ' B::12 ', 'B::9'] });
        expect(readAndPinEntries).toHaveBeenCalledWith(['B::9', 'B::12']);
        expect(out).toContain('### Blood Tax [B::9]\nFull canonical law text.');
        expect(out).toContain('### Iron Citadel [B::12]\nFortress built on basalt.');
        expect(out).toContain('Pinned 2 entries');

        // String pass-through supported
        readAndPinEntries.mockResolvedValueOnce('Custom formatted lore text.');
        const strOut = await readTool.action({ ids: 'B::9' });
        expect(readAndPinEntries).toHaveBeenLastCalledWith(['B::9']);
        expect(strOut).toBe('Custom formatted lore text.');
    });
});
