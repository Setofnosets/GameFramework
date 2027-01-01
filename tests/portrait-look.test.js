import { describe, it, expect, vi, beforeEach } from 'vitest';

const llmCalls = [];
let replies = [];

vi.mock('../src/host/st.js', () => ({
    extension_settings: {},
    getContext: () => ({ chat: [], characters: [] }),
    sendLlmRequest: vi.fn(async (args) => {
        llmCalls.push(args);
        const r = replies.shift() ?? '';
        if (r instanceof Error) throw r;
        return typeof r === 'string' ? r : JSON.stringify(r);
    }),
    saveSettingsDebounced: () => {},
    getRequestHeaders: () => ({}),
    name1: 'Alex',
    world_names: [],
    activateSillyTavernPersona: vi.fn(),
    hydrateCharacterCard: vi.fn(async () => null),
}));
vi.mock('../src/host/character-library.js', () => ({
    fetchPortraitAsDataUrl: vi.fn(async (src) => (src.includes('gone') ? '' : `data:image/png;base64,${btoa(src)}`)),
    downscaleDataUrl: async (d) => d,
    saveCharacterToLibrary: vi.fn(),
    listLibraryCharacters: () => [],
    getFormGroupFor: () => null,
}));

import { portraitSrcForSource, parsePortraitLook } from '../src/core/entities/portrait-look.js';
import { applyPortraitLook, portraitOptions, portraitLookNote } from '../src/host/portrait-look.js';
import { buildCharacterDraftFromSource, adaptLibraryNpcWithAi } from '../src/host/character-creator.js';
import { applyPortraitToDraft, cardPortraitSrc } from '../src/host/card-importer.js';
import { generateNarrativeCard } from '../src/host/narrative-card-generator.js';
import { createDefaultConfig } from '../src/core/config/blueprints.js';

const CARD = { name: 'Mara', avatar: 'mara b.png', description: 'Species: Half-orc\nAppearance: Scarred jaw.', personality: 'Blunt.' };
const LOOK = { picture: 'ok', appearance: 'Scarred jaw, green skin, white braid.', imageTags: 'green skin, white braid' };
const portrait = { profileId: 'eyes', maxTokens: 2000 };
const isVision = (c) => c.messages.some(m => Array.isArray(m.content));
const textOf = (c) => c.messages.map(m => (Array.isArray(m.content) ? m.content[0].text : m.content)).join('\n');
const imageOf = (c) => atob(c.messages[1].content[1].image_url.url.split(',')[1]);

beforeEach(() => { llmCalls.length = 0; replies = []; });

describe('portrait look', () => {
    it('finds the full-size picture of each source', () => {
        expect(portraitSrcForSource('st_card', CARD)).toBe('/characters/mara%20b.png');
        expect(portraitSrcForSource('st_persona', { avatarId: 'me.png' })).toBe('/User%20Avatars/me.png');
        expect(portraitSrcForSource('library', { portrait: '/x.png' })).toBe('/x.png');
        expect(portraitSrcForSource('st_card', { avatar: 'none' })).toBe('');
    });

    it('trusts only a card file\'s own picture, not the avatar name inside it', () => {
        expect(cardPortraitSrc(CARD)).toBe('/characters/mara%20b.png');
        expect(cardPortraitSrc(CARD, { fromFile: true })).toBe('');
        expect(cardPortraitSrc(CARD, { fromFile: true, filePortrait: 'data:image/png;base64,x' })).toBe('data:image/png;base64,x');
    });

    it('rejects replies from a model that did not see the picture', () => {
        expect(parsePortraitLook(JSON.stringify(LOOK)).ok).toBe(true);
        expect(parsePortraitLook('{"picture":"none","appearance":"made up"}')).toMatchObject({ ok: false, appearance: '' });
        expect(parsePortraitLook('{"picture":"unclear","appearance":"made up"}').ok).toBe(false);
        expect(parsePortraitLook('{"appearance":"made up"}').ok).toBe(false);
    });

    it('keeps the written appearance and says why when the picture cannot be used', async () => {
        const fields = { name: 'Mara', appearance: 'Scarred jaw.' };
        for (const [src, reply, why] of [['', null, /no picture/], ['/gone.png', null, /could not be loaded/], ['/a.png', new Error('no vision'), /no vision/]]) {
            replies = [reply];
            const r = await applyPortraitLook(fields, { src });
            expect(r.fields.appearance).toBe('Scarred jaw.');
            expect(portraitLookNote(r.portraitLook)).toMatch(why);
        }
        const abort = Object.assign(new Error('stop'), { name: 'AbortError' });
        replies = [abort];
        await expect(applyPortraitLook(fields, { src: '/a.png' })).rejects.toBe(abort);
    });

    it('uses the Portrait Reader profile, then the caller\'s', () => {
        expect(portraitOptions({}, false)).toBe(null);
        expect(portraitOptions({ workers: { overrides: { portraitReader: 'eyes' } } }, true, 'wiz').profileId).toBe('eyes');
        expect(portraitOptions({ workers: { overrides: {}, defaultClerkProfileId: 'clerk' } }, true, 'wiz').profileId).toBe('wiz');
    });
});

describe('Character Creator', () => {
    const build = (opts) => buildCharacterDraftFromSource({ sourceType: 'st_card', sourceData: CARD, ...opts });

    it('sends no picture unless asked', async () => {
        const d = await build({ mode: 'as_is' });
        expect(llmCalls).toHaveLength(0);
        expect(d.portraitLook).toBeUndefined();
    });

    it('as-is: blends the portrait after the AI sort', async () => {
        replies = [{ appearance: 'A scarred jaw.', className: 'Smuggler' }, LOOK];
        const d = await build({ mode: 'as_is', sortWithAi: true, portrait });
        expect(llmCalls.map(isVision)).toEqual([false, true]);
        expect(llmCalls[1].profileId).toBe('eyes');
        expect(imageOf(llmCalls[1])).toBe('/characters/mara%20b.png');
        expect(textOf(llmCalls[1])).toMatch(/A scarred jaw/);
        expect(d).toMatchObject({ appearance: LOOK.appearance, imageTags: LOOK.imageTags, className: 'Smuggler', portraitLook: { used: true } });
    });

    it('fit story: the adapter works from the blended look', async () => {
        replies = [LOOK, { name: 'Mara', bio: 'New bio' }];
        const d = await build({ mode: 'fit_story', portrait });
        expect(llmCalls.map(isVision)).toEqual([true, false]);
        expect(textOf(llmCalls[1])).toContain(LOOK.appearance);
        expect(textOf(llmCalls[1])).toMatch(/written from the character's picture/);
        expect(d).toMatchObject({ appearance: LOOK.appearance, bio: 'New bio', source: 'ai_adapted' });
    });

    it('reads a persona picture', async () => {
        replies = [LOOK];
        await buildCharacterDraftFromSource({ sourceType: 'st_persona', sourceData: { name: 'Me', avatarId: 'me.png', description: 'A traveller.' }, portrait });
        expect(imageOf(llmCalls[0])).toBe('/User%20Avatars/me.png');
    });
});

describe('NPCs', () => {
    it('card import draft gets the blended look and logs no image data', async () => {
        const logPrompt = vi.fn();
        const runtime = { getConfig: () => ({ workers: { overrides: { portraitReader: 'eyes' } } }), clerk: { logPrompt } };
        replies = [LOOK];
        const r = await applyPortraitToDraft(runtime, { name: 'Mara', role: 'Captain', appearance: 'Scarred jaw.' }, { src: '/characters/m.png', rawCard: CARD });
        expect(r.draft).toMatchObject({ role: 'Captain', appearance: LOOK.appearance });
        expect(llmCalls[0].profileId).toBe('eyes');
        expect(JSON.stringify(logPrompt.mock.calls)).not.toMatch(/base64/);
    });

    it('Library NPC fitted to the story starts from the blended look', async () => {
        replies = [LOOK, { role: 'Captain', storyHook: 'At the docks.' }];
        const r = await adaptLibraryNpcWithAi({ record: { id: 'l1', name: 'Mara', appearance: 'Scarred jaw.', portrait: '/p.png' }, portrait });
        expect(r).toMatchObject({ source: 'ai', portraitLook: { used: true }, npc: { appearance: LOOK.appearance, role: 'Captain' } });
    });
});

describe('narrative card', () => {
    const run = (unit, extra) => generateNarrativeCard({ unit, config: createDefaultConfig('lite_rp'), source: { type: 'st_card', data: CARD }, portrait, ...extra });

    it('works without the AI sort, and passes the look on with it', async () => {
        replies = [LOOK];
        expect((await run({ name: 'Hero' }, { useAi: false })).fields.appearance).toBe(LOOK.appearance);
        replies = [LOOK, { appearance: 'Green-skinned, white braid.' }];
        const r = await run({ name: 'Hero' });
        expect(textOf(llmCalls[2])).toContain(LOOK.appearance);
        expect(r.fields.appearance).toBe('Green-skinned, white braid.');
    });

    it('makes no picture call when the filled appearance is kept', async () => {
        const r = await run({ name: 'Hero', appearance: 'Mine.' }, { useAi: false });
        expect(llmCalls).toHaveLength(0);
        expect(portraitLookNote(r.portraitLook)).toMatch(/already has/);
    });
});
