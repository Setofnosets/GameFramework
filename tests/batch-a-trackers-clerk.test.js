import { describe, it, expect } from 'vitest';
import { worldModule } from '../src/modules/world.js';
import { notebookModule } from '../src/modules/notebook.js';
import {
    npcsModule,
    exportPortableNpcs,
    importPortableNpcs,
    sanitizePortraitUrl,
} from '../src/modules/npcs.js';
import {
    STORY_CONFIG_FIELDS,
    buildThinkingCapNudge,
    addCustomBannedPhrase,
    removeCustomBannedPhrase,
} from '../src/modules/writing-craft.js';
import { buildClerkMessages } from '../src/modules/clerk-protocol.js';

describe('Batch A — World State Module', () => {
    it('supports seedsAdd, seedsRemove (numbered & substring), and threads/timers removal', () => {
        let state = worldModule.empty();
        expect(state.seeds).toEqual([]);

        state = worldModule.apply(state, {
            seedsAdd: ['Broken compass', 'Letter from Marta', 'Key to the cellar'],
            threadsAdd: ['Find the thief', 'Pay tavern debt'],
            timers: ['Rent due: 3 turns', 'Storm arrives: 2 hours'],
        }).state;

        expect(state.seeds).toHaveLength(3);
        expect(state.threads).toHaveLength(2);
        expect(state.timers).toHaveLength(2);

        // Numbered removal (#1) and substring removal
        state = worldModule.apply(state, {
            seedsRemove: [1, 'cellar'],
            threadsRemove: ['tavern'],
            timersRemove: ['storm'],
        }).state;

        expect(state.seeds).toEqual(['Letter from Marta']);
        expect(state.threads).toEqual(['Find the thief']);
        expect(state.timers).toEqual(['Rent due: 3 turns']);
    });

    it('performs smart timer countdown matching in place unless replaceTimers is true', () => {
        let state = worldModule.empty();
        state = worldModule.apply(state, {
            timers: ['Rent due: 3 turns', 'Guard patrol: 5 min'],
        }).state;

        // Update Rent due in place without wiping Guard patrol
        state = worldModule.apply(state, {
            timers: ['Rent due: 2 turns'],
        }).state;
        expect(state.timers).toEqual(['Rent due: 2 turns', 'Guard patrol: 5 min']);

        // replaceTimers wipes unrelated timers
        state = worldModule.apply(state, {
            timers: ['Dawn: 1 hour'],
            replaceTimers: true,
        }).state;
        expect(state.timers).toEqual(['Dawn: 1 hour']);
    });

    it('auto-merges alias twins when a cast update adds an alias matching another cast key', () => {
        let state = worldModule.empty();
        state = worldModule.apply(state, {
            cast: [
                { name: 'Stranger', presence: 'present', outfit: 'hooded cloak' },
                { name: 'Elena', presence: 'present', mood: 'wary' },
            ],
        }).state;
        expect(Object.keys(state.cast)).toHaveLength(2);

        const res = worldModule.apply(state, {
            cast: [{ name: 'Elena', aliases: ['Stranger'] }],
        });
        expect(Object.keys(res.state.cast)).toHaveLength(1);
        expect(res.state.cast.elena.outfit).toBe('hooded cloak');
        expect(res.state.cast.elena.aliases).toContain('Stranger');
    });

    it('supports removeCastFromScene and replaceWorld', () => {
        let state = worldModule.empty();
        state = worldModule.apply(state, {
            cast: [{ name: 'Kael', presence: 'present' }],
        }).state;

        state = worldModule.apply(state, { removeCastFromScene: 'Kael' }).state;
        expect(state.cast.kael.presence).toBe('offscreen');

        state = worldModule.apply(state, {
            replaceWorld: {
                time: 'Day 2, 08:00 AM',
                location: 'Harbor',
                weather: 'Foggy',
                pc: { outfit: 'wool coat', position: 'pier', visibleCondition: 'tired', carrying: ['lantern'] },
                cast: {},
                threads: ['Board the ship'],
                seeds: ['Cracked spyglass'],
                timers: ['Ship departs: 1 hour'],
            },
        }).state;
        expect(state.location).toBe('Harbor');
        expect(state.seeds).toEqual(['Cracked spyglass']);
        expect(state.pc.outfit).toBe('wool coat');
    });

    it('omits secrets and seeds when notebook is enabled, and supports scene-only detail', () => {
        let state = worldModule.empty();
        state = worldModule.apply(state, {
            time: 'Night',
            location: 'Inn',
            cast: [{ name: 'Mira', presence: 'present', mood: 'calm', secret: 'Works for the guild' }],
            threadsAdd: ['Investigate murder'],
            seedsAdd: ['Silver ring'],
        }).state;

        const withNb = worldModule.projectForPrompt(state, { config: { modules: { notebook: true } } });
        expect(withNb.fullText).not.toContain('Works for the guild');
        expect(withNb.fullText).not.toContain('Seeds:');

        const withoutNb = worldModule.projectForPrompt(state, { config: { modules: { notebook: false } } });
        expect(withoutNb.fullText).toContain('Works for the guild');
        expect(withoutNb.fullText).toContain('Seeds: Silver ring');

        const sceneOnly = worldModule.projectForPrompt(state, { config: { world: { detail: 'scene' } } });
        expect(sceneOnly.fullText).not.toContain('Active Threads:');
        expect(sceneOnly.fullText).not.toContain('Pacing:');
    });
});

describe('Batch A — Author\'s Notebook Module', () => {
    it('supports partial reveal, full reveal, restore, editTruth (clueIdeas/hiddenFrom), and deleteTruthId', () => {
        let state = notebookModule.empty();
        state = notebookModule.apply(state, {
            addTruths: [{ truth: 'The mayor forged the will', hiddenFrom: ['PC', 'Elena'], when: 'Vault opened' }],
        }).state;
        expect(state.truths[0].id).toBe('T1');

        // Partial reveal to Elena -> still hidden from PC
        state = notebookModule.apply(state, {
            revealTruths: [{ truthId: 'T1', who: 'Elena', how: 'learned' }],
        }).state;
        expect(state.truths[0].revealed).toBe(false);
        expect(state.truths[0].hiddenFrom).toEqual(['PC']);

        // Partial reveal to PC -> hiddenFrom empty -> fully revealed
        state = notebookModule.apply(state, {
            revealTruths: [{ truthId: 'T1', who: 'PC', how: 'learned' }],
        }).state;
        expect(state.truths[0].revealed).toBe(true);

        // Restore
        state = notebookModule.apply(state, { restoreTruthId: 'T1' }).state;
        expect(state.truths[0].revealed).toBe(false);

        // User edit clueIdeas & hiddenFrom
        state = notebookModule.apply(state, {
            editTruth: { id: 'T1', clueIdeas: 'Ink smudge on seal', hiddenFrom: ['PC', 'Marcus'] },
        }, { source: 'user' }).state;
        expect(state.truths[0].clueIdeas).toBe('Ink smudge on seal');
        expect(state.truths[0].hiddenFrom).toEqual(['PC', 'Marcus']);

        // Delete
        state = notebookModule.apply(state, { deleteTruthId: 'T1' }).state;
        expect(state.truths).toHaveLength(0);
    });
});

describe('Batch A — NPCs Module', () => {
    it('allows updating portrait, imageOnly, custom fields, and ignore/unignore names', () => {
        let state = npcsModule.empty();
        state = npcsModule.apply(state, {
            create: [{ name: 'Talia', role: 'Merchant' }],
        }).state;

        state = npcsModule.apply(state, {
            update: [
                { key: 'talia', field: 'portrait', op: '~', value: 'https://example.com/talia.png' },
                { key: 'talia', field: 'imageOnly', op: '~', value: true },
                { key: 'talia', field: 'factionRank', op: '~', value: 'Captain' },
            ],
        }, { source: 'user' }).state;

        expect(state.records.talia.portrait).toBe('https://example.com/talia.png');
        expect(state.records.talia.imageOnly).toBe(true);
        expect(state.records.talia.factionRank).toBe('Captain');

        state = npcsModule.apply(state, { ignoreName: 'Guard #1' }).state;
        expect(state.ignoredNames).toContain('Guard #1');
        state = npcsModule.apply(state, { unignoreName: 'guard #1' }).state;
        expect(state.ignoredNames).toEqual([]);
    });

    it('exports and imports portable NPCs with portrait URL sanitization', () => {
        expect(sanitizePortraitUrl('javascript:alert(1)')).toBe('');
        expect(sanitizePortraitUrl('https://cdn.example.com/a.webp')).toBe('https://cdn.example.com/a.webp');
        expect(sanitizePortraitUrl('data:image/png;base64,AAAA')).toBe('data:image/png;base64,AAAA');
        expect(sanitizePortraitUrl('/characters/test.png')).toBe('/characters/test.png');

        let state = npcsModule.empty();
        state = npcsModule.apply(state, {
            create: [{ name: 'Orin', role: 'Smith', portrait: 'https://example.com/orin.png' }],
        }).state;

        const exported = exportPortableNpcs(state.records);
        const imported = importPortableNpcs(exported, { mode: 'replace' });
        expect(imported.ok).toBe(true);
        expect(imported.count).toBe(1);
        expect(imported.records.orin.portrait).toBe('https://example.com/orin.png');

        // Malicious portrait sanitized on import
        const badJson = JSON.stringify({ npcs: [{ name: 'Bad', portrait: 'javascript:evil()' }] });
        const safe = importPortableNpcs(badJson, { mode: 'merge', existing: imported.records });
        expect(safe.records.bad.portrait).toBe('');
        expect(safe.records.orin.name).toBe('Orin');
    });
});

describe('Batch A — Writing Craft & Clerk Protocol', () => {
    it('exports STORY_CONFIG_FIELDS, buildThinkingCapNudge, and banned phrase helpers', () => {
        const ids = STORY_CONFIG_FIELDS.map(f => f.id);
        for (const req of ['pov', 'pace', 'tone', 'genre', 'culture', 'era', 'focus', 'narratorPresence', 'npcSpeechStyle', 'npcDisposition', 'difficulty', 'friction', 'explicitness', 'length']) {
            expect(ids).toContain(req);
        }

        expect(buildThinkingCapNudge({ writingCraft: { enabled: false, addons: { thinkingCap: true } } })).toBe('');
        const nudge = buildThinkingCapNudge({ writingCraft: { enabled: true, addons: { thinkingCap: true } } });
        expect(nudge).toContain('<Thinking_Cap>');
        expect(nudge).toContain('</Thinking_Cap>');

        let list = addCustomBannedPhrase([], 'shivers down my spine');
        list = addCustomBannedPhrase(list, 'Shivers Down My Spine'); // dedupe
        expect(list).toHaveLength(1);
        list = removeCustomBannedPhrase(list, 'shivers down my spine');
        expect(list).toHaveLength(0);
    });

    it('includes Deep Currents, 3-Gate NPC test, 3-Tier Secrets, seeds, maps.transactions, and lorebookContext in Clerk prompt', () => {
        const msgs = buildClerkMessages({
            config: { modules: { world: true, npcs: true, dungeonMaps: true } },
            state: {},
            recentMessages: [],
            latestAssistantText: 'They entered the crypt.',
            lorebookContext: 'The Crypt of Ash is sealed by three runes.',
        });
        const sys = msgs[0].content;
        const usr = msgs[1].content;
        expect(sys).toContain('Deep Currents');
        expect(sys).toContain('3-Gate NPC Creation Test');
        expect(sys).toContain('3-Tier Secrets');
        expect(sys).toContain('"seedsAdd"');
        expect(sys).toContain('"maps"');
        expect(sys).toContain('"transactions"');
        expect(usr).toContain('ACTIVE LOREBOOK CONTEXT:');
        expect(usr).toContain('The Crypt of Ash is sealed by three runes.');
    });

    it('filters player aliases ("Hero", userName) out of world.cast and npcs.records and replaces default Hero in Clerk snapshot', () => {
        let w = worldModule.empty();
        w = worldModule.apply(w, {
            scene: { here: ['+Hero', '+Alice', '+Noc'] },
            cast: [
                { name: 'Hero', outfit: 'Tattered cloak', position: 'At the arch' },
                { name: 'Noc', mood: 'Wary' },
            ],
        }, { seq: 1, source: 'clerk', userNames: ['Alice'] }).state;
        expect(Object.values(w.cast).map(c => c.name)).toEqual(['Noc']);
        expect(w.pc.outfit).toBe('Tattered cloak');

        let n = npcsModule.empty();
        n = npcsModule.apply(n, {
            create: [{ name: 'Hero', role: 'PC' }, { name: 'Alice', role: 'Player' }, { name: 'Noc', role: 'Guide' }],
        }, { seq: 1, source: 'clerk', userNames: ['Alice'] }).state;
        expect(Object.values(n.records).map(r => r.name)).toEqual(['Noc']);

        const msgs = buildClerkMessages({
            config: { modules: { world: true, rpgSheet: true } },
            state: { rpgSheet: { pc: { name: 'Hero', hp: 25 }, quests: [] } },
            userName: 'Alice',
        });
        expect(msgs[0].content).toContain('NEVER include the player character');
        expect(msgs[1].content).not.toContain('"name":"Hero"');
        expect(msgs[1].content).toContain('"name":"Alice"');
    });
});
