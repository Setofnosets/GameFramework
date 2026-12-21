import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import {
    summarizeEntryCard,
    buildLoreTaxonomy,
    buildTaxonomySummaryMessages,
    parseTaxonomySummaryResponse,
    buildFolderRoutingQuestions,
    applyFolderRoutingAnswers,
    scoreFoldersLocally,
    collectFolderCandidates,
} from '../src/core/lorebook/taxonomy.js';

const SAVARRA_PATH = 'C:\\Users\\locua\\OneDrive\\Escritorio\\KI\\extensions\\clean_ST\\SillyTavern\\data\\default-user\\worlds\\savarra.json';
const AETHELIS_PATH = path.resolve(process.cwd(), 'examples/aethelis.lorebook.json');

describe('summarizeEntryCard', () => {
    it('returns cached AI summary when contentHash matches (object or Map)', () => {
        const entry = {
            id: 'book::1',
            title: 'Winter City',
            keys: ['Winter City', 'Boreal Capital'],
            content: 'A vast frozen citadel ruled by Queen Alissa.',
            contentHash: 'deadbeef',
        };
        expect(summarizeEntryCard(entry, { aiSummaryCache: { deadbeef: 'Frozen capital of Boreal Elves.' } }))
            .toBe('Frozen capital of Boreal Elves.');
        expect(summarizeEntryCard(entry, { aiSummaryCache: new Map([['deadbeef', 'Capital ruled by Alissa.\nLine 2']]) }))
            .toBe('Capital ruled by Alissa. Line 2');
    });

    it('strips markdown, stays within maxChars, and includes distinctive keys not in title', () => {
        const entry = {
            id: 'book::2',
            title: 'Belharan Stew',
            keys: ['Belharan Stew', 'BelharStew', 'Belharan Empire'],
            content: '### Overview\n> **Belharan Stew** is a staple dish of the ancient empire.\n\nIt warms travelers across snowdrifts and carries potent *transformative* magic across long journeys in the north.',
        };
        const card = summarizeEntryCard(entry, { maxChars: 140 });
        expect(card.length).toBeLessThanOrEqual(140);
        expect(card).not.toMatch(/[\r\n]/);
        expect(card).not.toContain('**');
        expect(card).not.toContain('###');
        expect(card).toContain('Belharan Stew');
        expect(card).toContain('BelharStew');
    });

    it('respects tight maxChars bounds and handles raw ST entries', () => {
        const rawEntry = {
            uid: 42,
            comment: 'Old Watchtower',
            key: ['watchtower', 'foothills'],
            content: 'An ancient crumbling stone watchtower overlooking the northern valley, once garrisoned by royal scouts before the long winter fell.',
        };
        const card = summarizeEntryCard(rawEntry, { maxChars: 80 });
        expect(card.length).toBeLessThanOrEqual(80);
        expect(card).not.toMatch(/[\r\n]/);
        expect(card).toContain('Old Watchtower');
    });

    it('avoids repeating base title when title has a short parenthetical tag', () => {
        const entry = {
            id: 'savarra::80',
            title: 'Winter Wolf (Quest)',
            keys: ['Winter Wolf', 'GweyrQuest'],
            content: '**Winter Wolf** is a side quest in the northern tundra following Gweyr.',
        };
        const card = summarizeEntryCard(entry, { maxChars: 140 });
        expect(card).toContain('(Quest)');
        expect(card).toContain('Winter Wolf');
        expect(card.indexOf('Winter Wolf')).toBe(card.lastIndexOf('Winter Wolf'));
    });
});

describe('buildLoreTaxonomy', () => {
    it('handles empty input cleanly', () => {
        const tax = buildLoreTaxonomy([]);
        expect(tax.folders).toEqual([]);
        expect(tax.entryCards).toEqual({});
        expect(tax.entryToFolder).toEqual({});
        expect(typeof tax.buildMs).toBe('number');
    });

    it('honors explicit group fields on organized books', () => {
        const entries = [
            { id: 'b::1', title: 'Ironhold', group: 'Cities', keys: ['Ironhold'], content: 'A walled mining city.' },
            { id: 'b::2', title: 'Sunport', group: 'Cities', keys: ['Sunport'], content: 'A bustling coastal port.' },
            { id: 'b::3', title: 'Mira', group: 'NPCs', keys: ['Mira'], content: 'A merchant selling spices.' },
            { id: 'b::4', title: 'Thorn', group: 'NPCs', keys: ['Thorn'], content: 'A veteran city guard captain.' },
            { id: 'b::5', title: 'Silver Leaf', group: 'Items', keys: ['Silver Leaf'], content: 'A healing herb.' },
            { id: 'b::6', title: 'Ruby Vial', group: 'Items', keys: ['Ruby Vial'], content: 'A potent crimson potion.' },
        ];
        const tax = buildLoreTaxonomy(entries, { maxFolders: 10, minFolderSize: 2 });
        const labels = tax.folders.map(f => f.label).sort();
        expect(labels).toEqual(['Cities', 'Items', 'NPCs']);
        expect(tax.entryToFolder['b::1']).toBe(tax.entryToFolder['b::2']);
        expect(tax.entryToFolder['b::3']).toBe(tax.entryToFolder['b::4']);
        expect(tax.entryToFolder['b::5']).toBe(tax.entryToFolder['b::6']);
    });

    it('honors title prefixes (Colon: and [Bracket]) when widely used', () => {
        const entries = [
            { id: 'p::1', title: 'Region: Northvale', keys: ['Northvale'], content: 'Snowy northern kingdom.' },
            { id: 'p::2', title: 'Region: Ambercoast', keys: ['Ambercoast'], content: 'Warm southern shoreline.' },
            { id: 'p::3', title: 'NPC: Aldric', keys: ['Aldric'], content: 'Innkeeper of Northvale.' },
            { id: 'p::4', title: 'NPC: Tessa', keys: ['Tessa'], content: 'Herbalist of Ambercoast.' },
            { id: 'p::5', title: '[Skill] Fireball', keys: ['Fireball'], content: 'A blazing arcane projectile.' },
            { id: 'p::6', title: '[Skill] Frost Nova', keys: ['Frost Nova'], content: 'A radial freezing burst.' },
        ];
        const tax = buildLoreTaxonomy(entries, { maxFolders: 10, minFolderSize: 2 });
        const labels = tax.folders.map(f => f.label).sort();
        expect(labels).toEqual(['NPC', 'Region', 'Skill']);
    });

    it('splits oversized ungrouped buckets (>35 entries) deterministically up to maxFolders', () => {
        const regions = ['Frostpeak', 'Sunmarsh', 'Ashenvale', 'Mistfjord'];
        const entries = [];
        for (let i = 0; i < 120; i++) {
            const region = regions[i % regions.length];
            entries.push({
                id: `syn::${i}`,
                uid: i,
                bookName: 'syn',
                title: `Citizen ${i} of ${region}`,
                keys: [`Citizen ${i}`, region, `${region} guard`],
                content: `Citizen ${i} is a resident warrior living in ${region} who guards the outer gates.`,
                contentHash: `hash_${i}`,
            });
        }
        const tax1 = buildLoreTaxonomy(entries, { maxFolders: 8, minFolderSize: 5 });
        const tax2 = buildLoreTaxonomy(entries, { maxFolders: 8, minFolderSize: 5 });

        expect(tax1.folders.length).toBeGreaterThanOrEqual(4);
        expect(tax1.folders.length).toBeLessThanOrEqual(8);
        for (const f of tax1.folders) {
            expect(f.count).toBe(f.entryIds.length);
            expect(f.count).toBeLessThanOrEqual(35);
            expect(Object.keys(f).sort()).toEqual(['count', 'description', 'entryIds', 'id', 'label', 'topKeys']);
        }
        expect(Object.keys(tax1.entryToFolder).length).toBe(120);
        expect(Object.keys(tax1.entryCards).length).toBe(120);
        // Determinism check
        expect(tax1.folders).toEqual(tax2.folders);
    });

    it('deduplicates duplicate IDs and integrates aiSummaryCache', () => {
        const entries = [
            { id: 'd::1', title: 'Alpha', keys: ['Alpha'], content: 'First entry.', contentHash: 'h1' },
            { id: 'd::1', title: 'Alpha Dup', keys: ['Alpha'], content: 'Duplicate.', contentHash: 'h1' },
            { id: 'd::2', title: 'Beta', keys: ['Beta'], content: 'Second entry.', contentHash: 'h2' },
        ];
        const tax = buildLoreTaxonomy(entries, {
            aiSummaryCache: { h1: 'Cached summary for Alpha.' },
        });
        expect(Object.keys(tax.entryToFolder)).toEqual(['d::1', 'd::2']);
        expect(tax.entryCards['d::1']).toBe('Cached summary for Alpha.');
    });
});

describe('AI indexer prompt and parser', () => {
    it('builds valid chat messages and safely parses noisy JSON responses', () => {
        const messages = buildTaxonomySummaryMessages([
            { id: 'b::1', title: 'Kael', keys: ['Kael', 'smith'], content: '**Kael** is a taciturn blacksmith in **Oakhaven**.' },
            { id: 'b::2', title: 'Oakhaven', keys: ['Oakhaven'], content: 'A small logging village along the river.' },
        ]);
        expect(messages).toHaveLength(2);
        expect(messages[0].role).toBe('system');
        expect(messages[1].role).toBe('user');
        expect(messages[1].content).toContain('b::1');
        expect(messages[1].content).toContain('b::2');

        const noisy = `<think>Summarizing entries briefly...</think>\nHere you go:\n\`\`\`json\n{\n  "summaries": {\n    "b::1": "Taciturn blacksmith living in Oakhaven.",\n    "b::2": "Small riverside logging village.",\n    "bad": 123,\n  }\n}\n\`\`\``;
        expect(parseTaxonomySummaryResponse(noisy)).toEqual({
            'b::1': 'Taciturn blacksmith living in Oakhaven.',
            'b::2': 'Small riverside logging village.',
        });

        expect(parseTaxonomySummaryResponse('not valid json at all')).toEqual({});
        expect(parseTaxonomySummaryResponse('')).toEqual({});
    });
});

describe('Stage 1 Coarse Folder Router', () => {
    const folders = [
        {
            id: 'locations_frost',
            label: 'Locations: Frost Marches',
            description: 'Frozen keeps, wayforts, and mountain passes (20 entries)',
            topKeys: ['frost marches', 'wayfort', 'glacial rift', 'snow'],
            entryIds: ['a::1', 'a::2'],
            count: 20,
        },
        {
            id: 'items_alchemy',
            label: 'Items & Potions',
            description: 'Consumable brews, herbs, and relics (18 entries)',
            topKeys: ['potion', 'elixir', 'transformative', 'herb'],
            entryIds: ['b::1', 'b::2'],
            count: 18,
        },
        {
            id: 'factions_guilds',
            label: 'Factions & Mercenaries',
            description: 'Companies, clans, and noble houses (15 entries)',
            topKeys: ['mercenaries', 'guild', 'caravan', 'council'],
            entryIds: ['c::1', 'c::2'],
            count: 15,
        },
    ];

    it('builds Decisions noul questions and applies threshold + cap', () => {
        const { questions, folderMap } = buildFolderRoutingQuestions(folders);
        expect(Object.keys(questions)).toEqual(['lore_folder__0', 'lore_folder__1', 'lore_folder__2']);
        expect(questions.lore_folder__0.type).toBe('noul');
        expect(questions.lore_folder__0.instructions).toContain('Locations: Frost Marches');
        expect(folderMap).toEqual({
            lore_folder__0: 'locations_frost',
            lore_folder__1: 'items_alchemy',
            lore_folder__2: 'factions_guilds',
        });

        const openIds = applyFolderRoutingAnswers({
            lore_folder__0: { type: 'noul', noul: 0.91 },
            lore_folder__1: { type: 'noul', noul: 0.42 },
            lore_folder__2: 0.77,
        }, folderMap, { threshold: 0.5, maxFoldersOpen: 2 });
        expect(openIds).toEqual(['locations_frost', 'factions_guilds']);

        const capped = applyFolderRoutingAnswers({
            lore_folder__0: { type: 'noul', noul: 0.8 },
            lore_folder__1: { type: 'noul', noul: 0.95 },
            lore_folder__2: true,
        }, folderMap, { threshold: 0.5, maxFoldersOpen: 2 });
        expect(capped).toEqual(['factions_guilds', 'items_alchemy']);
    });

    it('scores folders locally with token/key overlap and IDF (works after JSON round-trip)', () => {
        const roundTripped = JSON.parse(JSON.stringify(folders));
        expect(scoreFoldersLocally(roundTripped, ['frost marches', 'wayfort'])).toEqual(['locations_frost']);
        expect(scoreFoldersLocally(roundTripped, 'brew a transformative elixir')).toEqual(['items_alchemy']);
        expect(scoreFoldersLocally(roundTripped, ['mercenaries', 'guild'])).toEqual(['factions_guilds']);
        expect(scoreFoldersLocally(roundTripped, [])).toEqual([]);
    });
});

describe('Stage 2 Fine Candidate Collector', () => {
    it('collects round-robin across opened folders, pins first, skips nativeActiveIds, attaches entryCard', () => {
        const entriesById = new Map([
            ['p::1', { id: 'p::1', title: 'Pinned Entry', content: 'Always relevant.' }],
            ['f1::1', { id: 'f1::1', title: 'F1 One', content: 'Folder 1 entry 1.' }],
            ['f1::2', { id: 'f1::2', title: 'F1 Two', content: 'Folder 1 entry 2.' }],
            ['f1::3', { id: 'f1::3', title: 'F1 Three', content: 'Folder 1 entry 3.' }],
            ['f2::1', { id: 'f2::1', title: 'F2 One', content: 'Folder 2 entry 1.' }],
            ['f2::2', { id: 'f2::2', title: 'F2 Two', content: 'Folder 2 entry 2.' }],
        ]);
        const taxonomy = {
            folders: [
                { id: 'f1', entryIds: ['f1::1', 'f1::2', 'f1::3'] },
                { id: 'f2', entryIds: ['f2::1', 'f2::2'] },
            ],
            entryCards: {
                'p::1': 'Pinned card',
                'f1::1': 'F1-1 card',
                'f1::2': 'F1-2 card',
                'f1::3': 'F1-3 card',
                'f2::1': 'F2-1 card',
                'f2::2': 'F2-2 card',
            },
            entryToFolder: {
                'f1::1': 'f1',
                'f1::2': 'f1',
                'f1::3': 'f1',
                'f2::1': 'f2',
                'f2::2': 'f2',
            },
        };

        const cands = collectFolderCandidates(taxonomy, entriesById, ['f1', 'f2'], {
            pinnedIds: ['p::1'],
            nativeActiveIds: ['f1::1', 'p::1'], // pinned stays despite nativeActive
            maxCandidates: 4,
        });

        expect(cands.map(c => c.id)).toEqual(['p::1', 'f1::2', 'f2::1', 'f1::3']);
        expect(cands[0].entryCard).toBe('Pinned card');
        expect(cands[1].folderId).toBe('f1');
        expect(cands[2].folderId).toBe('f2');
    });

    it('accepts plain object entriesById and respects maxCandidates=0', () => {
        const taxonomy = {
            folders: [{ id: 'f1', entryIds: ['x::1'] }],
            entryCards: { 'x::1': 'Card X' },
            entryToFolder: { 'x::1': 'f1' },
        };
        const obj = { 'x::1': { id: 'x::1', title: 'X', content: 'Body.' } };
        expect(collectFolderCandidates(taxonomy, obj, ['f1'], { maxCandidates: 5 })).toHaveLength(1);
        expect(collectFolderCandidates(taxonomy, obj, ['f1'], { maxCandidates: 0 })).toEqual([]);
    });
});

describe.runIf(fs.existsSync(SAVARRA_PATH))('Real-data: savarra.json (484 flat entries)', () => {
    it('builds balanced taxonomy in <150ms and routes accurately locally', () => {
        const data = JSON.parse(fs.readFileSync(SAVARRA_PATH, 'utf8'));
        const rawEntries = Object.values(data.entries).map(e => ({ ...e, bookName: 'savarra' }));
        expect(rawEntries.length).toBeGreaterThanOrEqual(480);

        const tax = buildLoreTaxonomy(rawEntries, { maxFolders: 20, minFolderSize: 5 });

        expect(tax.buildMs).toBeLessThan(150);
        expect(tax.folders.length).toBeGreaterThanOrEqual(10);
        expect(tax.folders.length).toBeLessThanOrEqual(20);
        expect(Object.keys(tax.entryToFolder).length).toBe(rawEntries.length);

        const counts = tax.folders.map(f => f.count);
        const minCount = Math.min(...counts);
        const maxCount = Math.max(...counts);
        expect(minCount).toBeGreaterThanOrEqual(5);
        expect(maxCount).toBeLessThanOrEqual(48); // ~24 avg, no mega-bucket

        for (const card of Object.values(tax.entryCards)) {
            expect(typeof card).toBe('string');
            expect(card.length).toBeGreaterThan(0);
            expect(card.length).toBeLessThanOrEqual(140);
            expect(card).not.toMatch(/[\r\n]/);
        }

        const routeCases = [
            { q: ['frost marches', 'wayfort'], target: 'savarra::450' },
            { q: ['transformative', 'potion', 'stew'], target: 'savarra::5' },
            { q: ['quest', 'gweyr', 'glacial rift'], target: 'savarra::80' },
            { q: ['drider', 'centaur', 'species'], target: 'savarra::13' },
            { q: ['queen alissa', 'winter city'], target: 'savarra::0' },
            { q: ['belharan stew', 'belharan empire'], target: 'savarra::5' },
            { q: ['harvest valley', 'marefolk'], target: 'savarra::2' },
            { q: ['old forest', 'dryad'], target: 'savarra::35' },
            { q: ['marked merk mercenaries', 'frost hound'], target: 'savarra::4' },
            { q: ['goddess', 'lumia', 'the seven'], target: 'savarra::250' },
        ];

        let hits = 0;
        for (const tc of routeCases) {
            const opened = scoreFoldersLocally(tax.folders, tc.q, { maxFoldersOpen: 3 });
            const targetFolder = tax.entryToFolder[tc.target];
            if (opened.includes(targetFolder)) hits++;
        }
        expect(hits).toBeGreaterThanOrEqual(9);
    });
});

describe.runIf(fs.existsSync(AETHELIS_PATH))('Real-data: aethelis.lorebook.json (prefix-organized)', () => {
    it('honors Region/Race/Item/Main Character title prefixes', () => {
        const data = JSON.parse(fs.readFileSync(AETHELIS_PATH, 'utf8'));
        const rawEntries = Object.values(data.entries).map(e => ({ ...e, bookName: 'aethelis' }));
        const tax = buildLoreTaxonomy(rawEntries, { maxFolders: 12, minFolderSize: 3 });
        const labels = tax.folders.map(f => f.label);
        expect(labels).toContain('Region');
        expect(labels).toContain('Race');
        expect(labels).toContain('Item');
        expect(Object.keys(tax.entryToFolder).length).toBe(rawEntries.length);
    });
});
