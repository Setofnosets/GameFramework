import { describe, it, expect, vi } from 'vitest';

const fakeChat = [];
let llmImpl = async () => '';

vi.mock('../src/host/st.js', () => ({
    getContext: () => ({ chatId: 'chat-1', chat: fakeChat }),
    sendLlmRequest: vi.fn((args) => llmImpl(args)),
    hydrateCharacterCard: vi.fn(),
    name1: 'Alex',
}));
vi.mock('../src/host/storage.js', () => ({ uploadGzipArchive: vi.fn() }));

import { createStateStore } from '../src/core/store/store.js';
import { worldModule } from '../src/modules/world.js';
import { npcsModule, mergeNpcRecords, createNpcRecord } from '../src/modules/npcs.js';
import { createClerkController } from '../src/host/clerk.js';

function makeStore(chat) {
    const meta = {};
    return createStateStore({
        adapter: {
            getChat: () => chat,
            getMeta: () => meta,
            saveMeta: () => {},
            saveChat: () => {},
        },
        modules: { world: worldModule, npcs: npcsModule },
    });
}

function freshChat() {
    return [
        { is_user: true, mes: 'Hi' },
        { is_user: false, mes: 'Reply', swipe_id: 0, swipes: ['Reply'], swipe_info: [{}] },
    ];
}

describe('manual edits on the same message', () => {
    it('keeps every user edit instead of replacing the previous one', () => {
        const chat = freshChat();
        const store = makeStore(chat);
        store.recordEntry(1, { module: 'npcs', delta: { create: [{ name: 'Mira', role: 'smith' }, { name: 'Tov', role: 'guard' }] } });

        store.recordEntry(1, { module: 'npcs', source: 'user', delta: { update: [{ key: 'mira', field: 'role', op: '~', value: 'blacksmith' }] } });
        store.recordEntry(1, { module: 'npcs', source: 'user', delta: { update: [{ key: 'tov', field: 'role', op: '~', value: 'captain' }] } });

        const recs = store.getState('npcs').records;
        expect(recs.mira.role).toBe('blacksmith');
        expect(recs.tov.role).toBe('captain');
    });

    it('a Clerk re-run on the same message does not override an earlier user edit', () => {
        const chat = freshChat();
        const store = makeStore(chat);
        store.recordEntry(1, { module: 'npcs', delta: { create: [{ name: 'Mira', role: 'smith' }] } });
        store.recordEntry(1, { module: 'npcs', source: 'user', delta: { update: [{ key: 'mira', field: 'role', op: '~', value: 'blacksmith' }] } });
        // Clerk runs again for the same message and swipe.
        store.recordEntry(1, { module: 'npcs', delta: { create: [{ name: 'Mira', role: 'smith' }], update: [{ key: 'mira', field: 'role', op: '~', value: 'smith' }] } });

        expect(store.getState('npcs').records.mira.role).toBe('blacksmith');
    });

    it('still replaces Clerk entries for the same message and swipe', () => {
        const chat = freshChat();
        const store = makeStore(chat);
        store.recordEntry(1, { module: 'npcs', delta: { create: [{ name: 'Mira' }] } });
        store.recordEntry(1, { module: 'npcs', delta: { create: [{ name: 'Tov' }] } });
        expect(Object.keys(store.getState('npcs').records)).toEqual(['tov']);
    });

    it('replace: false entries accumulate alongside the Clerk entry', () => {
        const chat = freshChat();
        const store = makeStore(chat);
        store.recordEntry(1, { module: 'npcs', delta: { create: [{ name: 'Mira' }] } });
        store.recordEntry(1, { module: 'npcs', source: 'scan', replace: false, delta: { create: [{ name: 'Tov' }] } });
        store.recordEntry(1, { module: 'npcs', source: 'scan', replace: false, delta: { create: [{ name: 'Ilse' }] } });
        expect(Object.keys(store.getState('npcs').records).sort()).toEqual(['ilse', 'mira', 'tov']);
    });
});

describe('newcomer merge', () => {
    function sceneWithNewcomer() {
        const chat = freshChat();
        chat.push({ is_user: true, mes: 'Go on' }, { is_user: false, mes: 'More', swipe_id: 0, swipes: ['More'], swipe_info: [{}] });
        const store = makeStore(chat);
        store.recordEntry(1, { module: 'world', delta: { scene: { here: ['+Alice'] } } });
        store.recordEntry(1, { module: 'npcs', delta: { create: [{ name: 'Alice', role: 'innkeeper' }] } });
        store.recordEntry(3, { module: 'world', delta: { scene: { here: ['Alice', 'Susan'] } } });
        store.recordEntry(3, { module: 'npcs', delta: { create: [{ name: 'Susan', appearance: 'red cloak', secrets: ['is a spy'] }] } });
        return { chat, store };
    }

    it('flags an unannounced newcomer', () => {
        const { store } = sceneWithNewcomer();
        expect(store.getState('world').cast.susan.unannounced).toBe(true);
    });

    it('folds the newcomer into the chosen cast member and NPC record', () => {
        const { store } = sceneWithNewcomer();
        store.recordUserEdit('world', { delta: { merge: { fromKey: 'susan', toKey: 'alice' } } });
        store.recordUserEdit('npcs', { delta: { mergeNpc: { from: 'Susan', into: 'Alice' } } });

        const cast = store.getState('world').cast;
        expect(Object.keys(cast)).toEqual(['alice']);
        expect(cast.alice.aliases).toContain('Susan');

        const recs = store.getState('npcs').records;
        expect(Object.keys(recs)).toEqual(['alice']);
        expect(recs.alice.role).toBe('innkeeper');
        expect(recs.alice.appearance).toBe('red cloak');
        expect(recs.alice.secrets).toContain('is a spy');
        expect(recs.alice.aliases).toContain('Susan');
    });

    it('does not recreate the newcomer when the Clerk names them again', () => {
        const { chat, store } = sceneWithNewcomer();
        store.recordUserEdit('world', { delta: { merge: { fromKey: 'susan', toKey: 'alice' } } });
        store.recordUserEdit('npcs', { delta: { mergeNpc: { from: 'Susan', into: 'Alice' } } });
        chat.push({ is_user: true, mes: 'Next' }, { is_user: false, mes: 'Susan smiles', swipe_id: 0, swipes: ['Susan smiles'], swipe_info: [{}] });
        store.recordEntry(5, { module: 'world', delta: { scene: { here: ['Susan'] } } });
        store.recordEntry(5, { module: 'npcs', delta: { create: [{ name: 'Susan' }] } });

        expect(Object.keys(store.getState('world').cast)).toEqual(['alice']);
        expect(Object.keys(store.getState('npcs').records)).toEqual(['alice']);
    });

    it('Keep separate clears the newcomer flag', () => {
        const { store } = sceneWithNewcomer();
        store.recordUserEdit('world', { delta: { dismissNewcomer: 'susan' } });
        const cast = store.getState('world').cast;
        expect(cast.susan.unannounced).toBe(false);
        expect(Object.keys(cast).sort()).toEqual(['alice', 'susan']);
    });

    it('mergeNpcRecords renames when only the newcomer has a record, and adds an alias when only the target does', () => {
        const onlyFrom = { susan: createNpcRecord({ name: 'Susan' }) };
        expect(mergeNpcRecords(onlyFrom, 'Susan', 'Alice')).toMatch(/Renamed/);
        expect(Object.keys(onlyFrom)).toEqual(['alice']);
        expect(onlyFrom.alice.aliases).toEqual(['Susan']);

        const onlyInto = { alice: createNpcRecord({ name: 'Alice' }) };
        expect(mergeNpcRecords(onlyInto, 'Susan', 'Alice')).toMatch(/alias/);
        expect(onlyInto.alice.aliases).toEqual(['Susan']);
    });
});

describe('NPC scan', () => {
    function makeClerk() {
        fakeChat.length = 0;
        fakeChat.push(...freshChat());
        const store = makeStore(fakeChat);
        const clerk = createClerkController({ store, getConfig: () => ({ workers: {} }), onStateChanged: () => {} });
        return { store, clerk };
    }

    it('times out instead of hanging when the backend never answers', async () => {
        const { clerk } = makeClerk();
        let aborted = false;
        llmImpl = ({ signal }) => new Promise(() => { signal?.addEventListener('abort', () => { aborted = true; }); });
        const res = await clerk.scanStoryForNpcs({ timeoutMs: 1000 });
        expect(res.ok).toBe(false);
        expect(res.message).toMatch(/timed out/i);
        expect(aborted).toBe(true);
    });

    it('adds scanned NPCs without replacing the Clerk entry for that message', async () => {
        const { store, clerk } = makeClerk();
        store.recordEntry(1, { module: 'npcs', delta: { create: [{ name: 'Mira' }] } });
        llmImpl = async () => JSON.stringify({ create: [{ name: 'Tov' }] });
        const res = await clerk.scanStoryForNpcs();
        expect(res.ok).toBe(true);
        expect(Object.keys(store.getState('npcs').records).sort()).toEqual(['mira', 'tov']);
    });
});
