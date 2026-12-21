import { describe, it, expect } from 'vitest';
import {
    hashEntryContent,
    indexLoreEntriesV2,
    mergeLorebookConfig,
    matchEntryKeywords,
    extractStateQueryChannels,
    SELECTIVE_LOGIC,
    DEFAULT_LOREBOOK_CONFIG,
} from '../src/core/lorebook/schema.js';
import {
    tokenizeLoreText,
    buildLoreSearchIndex,
    queryLoreIndex,
    isScoreDistributionAmbiguous,
} from '../src/core/lorebook/bm25-graph.js';
import {
    computeLoreSceneSignature,
    updateWorkingMemory,
    budgetLoreEntries,
    projectLoreZones,
} from '../src/core/lorebook/working-memory.js';

describe('lorebook/schema', () => {
    it('computes deterministic 32-bit hex hashes sensitive to title, keys, and content', () => {
        const base = { title: 'Citadel', keys: ['citadel', 'keep'], content: 'Stone fortress.' };
        const h1 = hashEntryContent(base);
        const h2 = hashEntryContent({ ...base });
        expect(h1).toMatch(/^[0-9a-f]{8}$/);
        expect(h1).toBe(h2);
        expect(hashEntryContent({ ...base, title: 'Spire' })).not.toBe(h1);
        expect(hashEntryContent({ ...base, keys: ['citadel'] })).not.toBe(h1);
        expect(hashEntryContent({ ...base, content: 'Marble fortress.' })).not.toBe(h1);
    });

    it('indexes raw ST object/array entries preserving all v2 metadata and filtering disabled entries by default', () => {
        const raw = {
            a: {
                uid: 7,
                comment: 'Order of Ash',
                key: ['ash order', 'ash'],
                keysecondary: ['ember'],
                selective: true,
                selectiveLogic: SELECTIVE_LOGIC.AND_ALL,
                constant: true,
                disable: false,
                order: 150,
                group: 'Factions',
                sticky: 4,
                cooldown: 2,
                delay: 1,
                caseSensitive: true,
                matchWholeWords: true,
                excludeRecursion: true,
                preventRecursion: false,
                position: 4,
                content: 'Monks sworn to keep the embers burning.',
            },
            b: {
                uid: 8,
                comment: 'Disabled Entry',
                key: ['ghost'],
                disable: true,
                content: 'Hidden lore.',
            },
        };

        const activeOnly = indexLoreEntriesV2(raw, 'MyBook', true);
        expect(activeOnly).toHaveLength(1);
        const e = activeOnly[0];
        expect(e).toMatchObject({
            id: 'MyBook::7',
            uid: 7,
            bookName: 'MyBook',
            readOnly: true,
            title: 'Order of Ash',
            keys: ['ash order', 'ash'],
            secondaryKeys: ['ember'],
            selective: true,
            selectiveLogic: 3,
            constant: true,
            disable: false,
            order: 150,
            group: 'Factions',
            sticky: 4,
            cooldown: 2,
            delay: 1,
            caseSensitive: true,
            matchWholeWords: true,
            excludeRecursion: true,
            preventRecursion: false,
            position: 4,
        });
        expect(e.tokenCount).toBeGreaterThan(0);
        expect(e.contentHash).toMatch(/^[0-9a-f]{8}$/);

        const withDisabled = indexLoreEntriesV2(raw, 'MyBook', false, { includeDisabled: true });
        expect(withDisabled).toHaveLength(2);
        expect(withDisabled[1].disable).toBe(true);
        expect(withDisabled[1].readOnly).toBe(false);
    });

    it('merges lorebook config with defaults without mutating defaults', () => {
        const cfg = mergeLorebookConfig({
            maxLoreTokens: 2400,
            stickyTurns: 5,
            managedBooks: ['Campaign_Lore'],
        });
        expect(cfg.maxLoreTokens).toBe(2400);
        expect(cfg.stickyTurns).toBe(5);
        expect(cfg.strategy).toBe('hybrid_expansion');
        expect(cfg.nativeCoexistence).toBe('supplement');
        expect(cfg.anchorPlacement).toBe('static_tail');
        expect(cfg.activateThreshold).toBe(0.60);
        expect(cfg.retainThreshold).toBe(0.35);
        expect(cfg.managedBooks).toEqual(['Campaign_Lore']);
        expect(DEFAULT_LOREBOOK_CONFIG.managedBooks).toEqual([]);
        expect(cfg.ambiguityRerankCap).toBe(10);
    });

    it('matches keywords with word boundaries, regex, case sensitivity, and all 4 selective logics', () => {
        // Short key (<=4 chars) defaults to whole-word matching
        const shortEntry = { keys: ['elf'], matchWholeWords: null, caseSensitive: false };
        expect(matchEntryKeywords(shortEntry, 'She spoke to an elf.')).toBe(true);
        expect(matchEntryKeywords(shortEntry, 'He kept it to himself.')).toBe(false);
        expect(matchEntryKeywords({ ...shortEntry, matchWholeWords: false }, 'He kept it to himself.')).toBe(true);

        // Case sensitivity
        const caseEntry = { keys: ['Ash'], caseSensitive: true, matchWholeWords: true };
        expect(matchEntryKeywords(caseEntry, 'The Ash council met.')).toBe(true);
        expect(matchEntryKeywords(caseEntry, 'Covered in ash.')).toBe(false);

        // Regex keys (including global flag safety and invalid regex resilience)
        const rxEntry = { keys: ['/dragon\\s+(king|queen)/gi', '/[unclosed/'] };
        expect(matchEntryKeywords(rxEntry, 'Bow before the Dragon Queen!')).toBe(true);
        expect(matchEntryKeywords(rxEntry, 'Bow before the Dragon Queen!')).toBe(true);
        expect(matchEntryKeywords(rxEntry, 'Just a lizard.')).toBe(false);

        // Selective logic: 0=AND_ANY, 1=NOT_ALL, 2=NOT_ANY, 3=AND_ALL
        const base = { keys: ['tower'], secondaryKeys: ['fire', 'ice'], selective: true };
        expect(matchEntryKeywords({ ...base, selectiveLogic: 0 }, 'The tower of fire.')).toBe(true);
        expect(matchEntryKeywords({ ...base, selectiveLogic: 0 }, 'The tower of stone.')).toBe(false);

        expect(matchEntryKeywords({ ...base, selectiveLogic: 1 }, 'The tower of fire.')).toBe(true);
        expect(matchEntryKeywords({ ...base, selectiveLogic: 1 }, 'The tower of fire and ice.')).toBe(false);

        expect(matchEntryKeywords({ ...base, selectiveLogic: 2 }, 'The tower of stone.')).toBe(true);
        expect(matchEntryKeywords({ ...base, selectiveLogic: 2 }, 'The tower of ice.')).toBe(false);

        expect(matchEntryKeywords({ ...base, selectiveLogic: 3 }, 'The tower of fire and ice.')).toBe(true);
        expect(matchEntryKeywords({ ...base, selectiveLogic: 3 }, 'The tower of fire.')).toBe(false);
    });

    it('extracts weighted query channels from GameFramework state and recency-decayed messages', () => {
        const state = {
            world: {
                location: 'Lantern Market',
                locationHierarchy: ['Savarra', 'Upper Ward'],
                cast: {
                    lyra: { name: 'Lyra Vance', aliases: ['Silver Fox'], presence: 'present' },
                    korin: { name: 'Korin', presence: 'remote' },
                    ghost: { name: 'Old King', presence: 'offscreen' },
                },
                threads: ['Missing caravan'],
            },
            rpgSheet: {
                pc: { className: 'Spellblade', species: 'Tiefling' },
                party: { ally1: { className: 'Cleric', species: 'Dwarf' } },
                quests: [
                    { title: 'Find the Lantern Seal', status: 'active', location: 'Vault' },
                    { title: 'Old Tutorial', status: 'completed' },
                ],
            },
            maps: {
                activeSiteId: 'site_1',
                sites: {
                    site_1: {
                        name: 'Sunken Cistern',
                        activeAreaId: 'a2',
                        areas: { a2: { name: 'Echoing Sluice' } },
                    },
                },
            },
            factions: {
                factions: {
                    guild: { name: 'Glassmakers Guild', territory: 'Canal Row' },
                },
            },
            economy: {
                items: [{ name: 'Sunstone Dagger' }],
            },
            notebook: {
                truths: [{ title: 'The mayor poisoned the well', revealed: false }],
            },
        };

        const msgs = [
            { content: 'Earlier we argued about tolls.' },
            { content: 'Then rain began to pour across the cobblestones.' },
            { content: 'A hooded courier pointed toward the cistern gate.' },
        ];

        const ch = extractStateQueryChannels(state, msgs, 'Check the lock carefully');
        expect(ch.high).toContain('Check the lock carefully');
        expect(ch.high).toContain('Lantern Market');
        expect(ch.high).toContain('Lyra Vance');
        expect(ch.high).toContain('Silver Fox');
        expect(ch.high).toContain('Korin');
        expect(ch.high).not.toContain('Old King');
        expect(ch.high).toContain('Find the Lantern Seal');
        expect(ch.high).not.toContain('Old Tutorial');
        expect(ch.high).toContain('Sunken Cistern');
        expect(ch.high).toContain('Echoing Sluice');

        expect(ch.medium).toContain('Missing caravan');
        expect(ch.medium).toContain('Glassmakers Guild');
        expect(ch.medium).toContain('Spellblade');
        expect(ch.medium).toContain('Tiefling');
        expect(ch.medium).toContain('Cleric');
        expect(ch.medium).toContain('Sunstone Dagger');
        expect(ch.medium).toContain('The mayor poisoned the well');

        expect(ch.base.length).toBe(3);
        expect(ch.base[0]).toContain('hooded courier');
    });
});

describe('lorebook/bm25-graph', () => {
    it('tokenizes text with stop-word removal and suffix stemming', () => {
        const tokens = tokenizeLoreText("The wolves are attacking the city's shadowed towers!");
        expect(tokens).not.toContain('the');
        expect(tokens).not.toContain('are');
        expect(tokens).toContain('wolf');
        expect(tokens).toContain('attack');
        expect(tokens).toContain('city');
        expect(tokens).toContain('shadow');
        expect(tokens).toContain('tower');
    });

    it('ranks field-weighted BM25 matches accurately and propagates 1-hop graph boosts including native seeds', () => {
        const raw = [
            { uid: 1, comment: 'Moonlight Apothecary', key: ['apothecary', 'moonlight'], content: 'Owned by Mira. Sells Voidbloom Elixir and operates under the Velvet Syndicate truce.' },
            { uid: 2, comment: 'Voidbloom Elixir', key: ['voidbloom'], content: 'Rare narcotic brewed from cavern lilies.' },
            { uid: 3, comment: 'Velvet Syndicate', key: ['syndicate'], preventRecursion: true, content: 'Mentions Crimson Ledger which should not recurse.' },
            { uid: 4, comment: 'Crimson Ledger', key: ['crimson ledger'], excludeRecursion: true, content: 'Secret debt registry.' },
            { uid: 5, comment: 'Unrelated Bakery', key: ['bread', 'flour'], content: 'Just mentions the word moonlight once in passing while baking sourdough.' },
        ];
        const entries = indexLoreEntriesV2(raw, 'Sav', true);
        const index = buildLoreSearchIndex(entries);

        // Graph edge A -> B exists for Apothecary -> Voidbloom and Apothecary -> Velvet Syndicate
        expect(index.graph.get('Sav::1')).toContain('Sav::2');
        expect(index.graph.get('Sav::1')).toContain('Sav::3');
        // preventRecursion / excludeRecursion respected
        expect(index.graph.has('Sav::3')).toBe(false);
        expect(index.graph.get('Sav::1') || []).not.toContain('Sav::4');

        // Title/key weighted hit beats casual content mention
        const results = queryLoreIndex(index, {
            channels: { high: ['moonlight'], medium: [], base: [] },
            useGraph: true,
            graphDamping: 0.4,
        });
        expect(results[0].entry.id).toBe('Sav::1');
        const voidbloom = results.find(r => r.entry.id === 'Sav::2');
        expect(voidbloom).toBeDefined();
        expect(voidbloom.breakdown.graphBoost).toBeGreaterThan(0);

        // Native-active ST entry acts as graph seed even when query has zero text overlap
        const seeded = queryLoreIndex(index, {
            channels: { high: [], medium: [], base: [] },
            nativeActiveIds: ['Sav::1'],
            useGraph: true,
            graphDamping: 0.35,
        });
        expect(seeded.some(r => r.entry.id === 'Sav::2' && r.breakdown.graphBoost > 0)).toBe(true);
        expect(seeded.every(r => r.normalizedScore >= 0 && r.normalizedScore <= 1)).toBe(true);
    });

    it('filters overly generic keys with DF > 15% from creating noisy graph hubs', () => {
        const raw = [];
        // 10 entries total; "kingdom" appears in 4 entries (40% > 15%)
        for (let i = 0; i < 10; i++) {
            raw.push({
                uid: i,
                comment: i === 0 ? 'Kingdom' : `Spot ${i}`,
                key: i === 0 ? ['kingdom'] : [`unique${i}`],
                content: i < 4 ? 'A vast kingdom hall with banners.' : 'Quiet woodland clearing.',
            });
        }
        const index = buildLoreSearchIndex(indexLoreEntriesV2(raw, 'DF', true));
        // Spot 1..3 should NOT have a graph edge pointing to DF::0 via generic word "kingdom"
        expect(index.graph.get('DF::1') || []).not.toContain('DF::0');
    });

    it('detects ambiguous score distributions accurately', () => {
        expect(isScoreDistributionAmbiguous([])).toBe(false);
        expect(isScoreDistributionAmbiguous([{ normalizedScore: 0.9 }])).toBe(false);

        const flat = [0.95, 0.91, 0.88, 0.85, 0.82].map(n => ({ normalizedScore: n }));
        expect(isScoreDistributionAmbiguous(flat, { topN: 5, spreadThreshold: 0.25 })).toBe(true);

        const sharp = [1.0, 0.65, 0.42, 0.21].map(n => ({ normalizedScore: n }));
        expect(isScoreDistributionAmbiguous(sharp, { topN: 4, spreadThreshold: 0.25 })).toBe(false);
    });

    it('indexes and queries 500 synthetic entries in under 100ms', () => {
        const topics = ['obsidian', 'cobalt', 'ember', 'frost', 'zephyr', 'crimson', 'verdigris', 'sable', 'ivory', 'amber'];
        const nouns = ['citadel', 'guild', 'relic', 'covenant', 'archive', 'harbor', 'shrine', 'academy', 'market', 'spire'];
        const raw = [];
        for (let i = 0; i < 500; i++) {
            const t = topics[i % topics.length];
            const n = nouns[Math.floor(i / 10) % nouns.length];
            const nextId = (i + 1) % 500;
            raw.push({
                uid: i,
                comment: `${t} ${n} #${i}`,
                key: [`${t}_${i}`, `${n}${i}`, t],
                content: `Lore entry ${i} describing the ${t} ${n} and its rivalry with entity_${nextId}. Travelers often trade spices, maps, and encrypted letters beneath weathered arches while wardens patrol the stone ramparts at dusk.`,
            });
        }
        const entries = indexLoreEntriesV2(raw, 'Perf', true);

        const t0 = performance.now();
        const index = buildLoreSearchIndex(entries);
        const results = queryLoreIndex(index, {
            channels: {
                high: ['obsidian citadel', 'entity_42'],
                medium: ['crimson guild'],
                base: ['We approached the weathered arches looking for encrypted letters.'],
            },
            nativeActiveIds: ['Perf::10'],
            topK: 24,
        });
        const elapsedMs = performance.now() - t0;

        expect(results.length).toBeGreaterThan(0);
        expect(results.length).toBeLessThanOrEqual(24);
        expect(elapsedMs).toBeLessThan(100);
    });
});

describe('lorebook/working-memory', () => {
    const mkEntries = () => indexLoreEntriesV2([
        { uid: 1, comment: 'World Law', constant: true, order: 200, key: ['law'], content: 'Magic draws a physical toll from the caster.' },
        { uid: 2, comment: 'Iron Tavern', order: 120, key: ['tavern'], content: 'A noisy dockside tavern.' },
        { uid: 3, comment: 'Dock Boss', order: 90, sticky: 2, cooldown: 2, key: ['boss'], content: 'Runs the harbor rackets.' },
        { uid: 4, comment: 'Smuggler Code', order: 80, delay: 3, key: ['code'], content: 'Secret knocking pattern.' },
        { uid: 5, comment: 'Harbor Fog', order: 70, key: ['fog'], content: 'Thick nightly mist hiding small skiffs.' },
        { uid: 6, comment: 'Salt Tax', order: 60, key: ['tax'], content: 'Tariff collected on incoming crates.' },
    ], 'WM', true);

    it('computes normalized scene signatures ignoring remote/offscreen cast', () => {
        const sig = computeLoreSceneSignature({
            world: {
                location: '  Iron  Tavern ',
                arcPhase: 'Rising Action',
                cast: {
                    a: { name: 'Zara', presence: 'present' },
                    b: { name: 'Alden', presence: 'present' },
                    c: { name: 'FarAway', presence: 'remote' },
                },
            },
        });
        expect(sig).toBe('iron tavern|alden,zara|rising action');
    });

    it('enforces scene anchor caching, Schmitt-trigger hysteresis, cooldowns, delay, tool pulls, and stubs', () => {
        const all = mkEntries();
        const byId = new Map(all.map(e => [e.id, e]));
        const mkScored = (pairs) => pairs.map(([id, norm, stateBoost = 0]) => ({
            entry: byId.get(id),
            score: norm * 10,
            normalizedScore: norm,
            breakdown: { keyword: 0, bm25: norm * 10, stateBoost, graphBoost: 0, matchedTerms: [] },
        }));

        // Turn 1: scene anchor (WM::2), working hit (WM::3), delayed entry (WM::4 blocked until turn 3), stub (WM::5)
        const r1 = updateWorkingMemory({}, {
            allEntries: all,
            scoredEntries: mkScored([
                ['WM::2', 0.95, 3.0],
                ['WM::3', 0.72, 0],
                ['WM::4', 0.85, 0], // delay=3 -> skipped at turn 1
                ['WM::5', 0.45, 0], // near-miss stub
                ['WM::6', 0.20, 0], // below retainThreshold
            ]),
            sceneSig: 'iron tavern|alden|setup',
            turn: 1,
            config: { stickyTurns: 2, activateThreshold: 0.60, retainThreshold: 0.35, maxStubs: 5 },
        });
        expect(r1.stats.sceneChanged).toBe(true);
        expect(r1.anchors.map(a => a.id)).toEqual(['WM::1', 'WM::2']); // sorted by order desc
        expect(r1.working.map(w => w.id)).toEqual(['WM::3']);
        expect(r1.stubs.map(s => s.id)).toEqual(['WM::5']);

        // Turn 2: same scene -> anchor cached even though WM::2 score dropped; WM::3 stays via hysteresis (0.40 >= retainThreshold)
        const r2 = updateWorkingMemory(r1.memory, {
            allEntries: all,
            scoredEntries: mkScored([
                ['WM::3', 0.40, 0],
            ]),
            sceneSig: 'iron tavern|alden|setup',
            turn: 2,
            config: { stickyTurns: 2, activateThreshold: 0.60, retainThreshold: 0.35 },
        });
        expect(r2.stats.sceneChanged).toBe(false);
        expect(r2.anchors.map(a => a.id)).toEqual(['WM::1', 'WM::2']);
        expect(r2.working.map(w => w.id)).toEqual(['WM::3']);

        // Turn 4: WM::3 drops to 0 and TTL expired -> expires and enters cooldown until turn 6
        const r4 = updateWorkingMemory(r2.memory, {
            allEntries: all,
            scoredEntries: mkScored([
                ['WM::3', 0.10, 0],
                ['WM::4', 0.80, 0], // turn 4 >= delay 3 -> now eligible
            ]),
            sceneSig: 'iron tavern|alden|setup',
            turn: 4,
            config: { stickyTurns: 2, activateThreshold: 0.60, retainThreshold: 0.35 },
        });
        expect(r4.working.map(w => w.id)).toEqual(['WM::4']);
        expect(r4.memory.cooldowns['WM::3']).toBe(6);

        // Turn 5: WM::3 still on cooldown so high score alone does NOT reactivate it
        const r5 = updateWorkingMemory(r4.memory, {
            allEntries: all,
            scoredEntries: mkScored([['WM::3', 0.90, 0]]),
            sceneSig: 'iron tavern|alden|setup',
            turn: 5,
            config: { stickyTurns: 2, activateThreshold: 0.60, retainThreshold: 0.35 },
        });
        expect(r5.working.some(w => w.id === 'WM::3')).toBe(false);

        // Turn 5 (re-eval with tool pull): toolPulledIds bypasses & clears cooldown
        const r5Tool = updateWorkingMemory(r5.memory, {
            allEntries: all,
            scoredEntries: [],
            toolPulledIds: ['WM::3'],
            sceneSig: 'iron tavern|alden|setup',
            turn: 5,
            config: { stickyTurns: 2, activateThreshold: 0.60, retainThreshold: 0.35 },
        });
        expect(r5Tool.working.some(w => w.id === 'WM::3' && w.source === 'tool')).toBe(true);
        expect(r5Tool.memory.cooldowns['WM::3']).toBeUndefined();
    });

    it('budgets per-entry tokens, maxActivations, native-WI dedup, and projects two zones with compact/minimal tiers', () => {
        const longText = 'Detailed world lore prose explaining ancient treaties, trade winds, tax customs, and guild rivalry. '.repeat(8);
        const anchors = [
            { id: 'A::1', title: 'Anchor One', content: 'Core rule.', tokenCount: 20, readOnly: true },
        ];
        const working = [
            { id: 'W::1', title: 'Native Dup', content: 'Already in native WI.', tokenCount: 50 },
            { id: 'W::2', title: 'Working Alpha', content: longText, tokenCount: 120 },
            { id: 'W::3', title: 'Working Beta', content: 'Brief note.', tokenCount: 80 },
            { id: 'W::4', title: 'Over Budget', content: 'Huge text.', tokenCount: 500 },
        ];
        const stubs = [
            { id: 'S::1', title: 'Stub One', content: 'Near-miss hint one.' },
            { id: 'S::2', title: 'Stub Two', content: 'Near-miss hint two.' },
        ];

        const budgeted = budgetLoreEntries({
            anchors,
            working,
            stubs,
            maxLoreTokens: 280,
            maxActivations: 3,
            nativeActiveIds: ['W::1'],
            coexistence: 'supplement',
        });
        expect(budgeted.dedupedNativeCount).toBe(1);
        expect(budgeted.anchors.map(e => e.id)).toEqual(['A::1']);
        expect(budgeted.working.map(e => e.id)).toEqual(['W::2', 'W::3']);
        expect(budgeted.droppedIds).toContain('W::4');
        expect(budgeted.totalTokens).toBeLessThanOrEqual(280);

        const projected = projectLoreZones({
            ...budgeted,
            anchorPlacement: 'static_tail',
        });
        expect(projected.staticText).toContain('<Lore_Anchors>');
        expect(projected.staticText).toContain('Anchor One (Card Lore)');
        expect(projected.dynamicFullText).toContain('<Active_Lorebook>');
        expect(projected.dynamicFullText).toContain('<Lore_Index>');
        expect(projected.dynamicCompactText.length).toBeLessThan(projected.dynamicFullText.length);
        expect(projected.dynamicMinimalText.length).toBeLessThan(projected.dynamicCompactText.length);
        expect(projected.stats).toMatchObject({
            anchorCount: 1,
            workingCount: 2,
            stubCount: budgeted.stubs.length,
            dedupedNativeCount: 1,
        });

        // Dynamic anchor placement moves anchors out of staticText
        const dynProj = projectLoreZones({ ...budgeted, anchorPlacement: 'dynamic' });
        expect(dynProj.staticText).toBe('');
        expect(dynProj.dynamicFullText).toContain('Anchor One');
    });

    it('prevents huge constant entries from starving dynamic entries and evicts by relevance score instead of equal-order ID', () => {
        // Mimics savarra.json: 5 massive constant entries totaling 4074t, all order=100
        const constants = [
            { id: 'Sav::160', title: 'Const 1', constant: true, order: 100, tokenCount: 1384, content: 'Huge constant 1.' },
            { id: 'Sav::134', title: 'Const 2', constant: true, order: 100, tokenCount: 872, content: 'Huge constant 2.' },
            { id: 'Sav::358', title: 'Const 3', constant: true, order: 100, tokenCount: 672, content: 'Huge constant 3.' },
            { id: 'Sav::114', title: 'Const 4', constant: true, order: 100, tokenCount: 658, content: 'Huge constant 4.' },
            { id: 'Sav::117', title: 'Const 5', constant: true, order: 100, tokenCount: 488, content: 'Huge constant 5.' },
        ];
        const topSceneHit = { id: 'Sav::67', title: 'Top Hit', order: 100, tokenCount: 250, content: 'Exact scene target.' };
        const lowSceneHit = { id: 'Sav::471', title: 'Lower Hit', order: 100, tokenCount: 250, content: 'Secondary entry.' };
        const workingHit = { id: 'Sav::329', title: 'Working Hit', order: 100, tokenCount: 300, content: 'Dynamic match.' };
        const toolHit = { id: 'Sav::99', title: 'Tool Hit', order: 100, tokenCount: 200, content: 'Narrator pulled.' };

        const all = [...constants, topSceneHit, lowSceneHit, workingHit, toolHit];
        const wm = updateWorkingMemory({}, {
            allEntries: all,
            scoredEntries: [
                { entry: topSceneHit, score: 10, normalizedScore: 1.0, breakdown: { stateBoost: 3.0 } },
                { entry: lowSceneHit, score: 7.5, normalizedScore: 0.75, breakdown: { stateBoost: 2.0 } },
                { entry: workingHit, score: 9.0, normalizedScore: 0.90, breakdown: { stateBoost: 0 } },
            ],
            toolPulledIds: ['Sav::99'],
            sceneSig: 'harbor|mira|setup',
            turn: 1,
            config: { maxActivations: 12, maxLoreTokens: 1800 },
        });

        const budgeted = budgetLoreEntries({
            anchors: wm.anchors,
            working: wm.working,
            stubs: wm.stubs,
            maxLoreTokens: 1800,
            maxActivations: 12,
        });

        expect(budgeted.totalTokens).toBeLessThanOrEqual(1800);
        // Tool pull, top scene hit (Sav::67), and working hit (Sav::329) MUST survive despite 4074t of constants!
        const allIds = [...budgeted.anchors, ...budgeted.working].map(e => e.id);
        expect(allIds).toContain('Sav::99');
        expect(allIds).toContain('Sav::67');
        expect(allIds).toContain('Sav::329');

        // Tight cap where only one scene anchor fits: Sav::67 (score 1.0) MUST beat Sav::471 (score 0.75) despite '67' > '471' lex!
        const tight = budgetLoreEntries({
            anchors: wm.anchors,
            working: [],
            stubs: [],
            maxLoreTokens: 300,
            maxActivations: 1,
        });
        expect(tight.anchors.map(a => a.id)).toEqual(['Sav::67']);
    });
});
