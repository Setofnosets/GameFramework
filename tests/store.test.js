import { describe, it, expect } from 'vitest';
import { applyPatch } from '../src/core/store/json-patch.js';
import { createStateStore } from '../src/core/store/store.js';

describe('RFC-6902 JSONPatch', () => {
    it('applies add, replace, remove, move, copy, and test immutably', () => {
        const orig = { a: 1, arr: ['x'], nested: { k: 'v' } };
        const res = applyPatch(orig, [
            { op: 'test', path: '/a', value: 1 },
            { op: 'replace', path: '/a', value: 2 },
            { op: 'add', path: '/arr/-', value: 'y' },
            { op: 'copy', from: '/nested/k', path: '/copied' },
            { op: 'move', from: '/nested/k', path: '/moved' },
            { op: 'remove', path: '/nested' },
        ]);
        expect(res.errors).toEqual([]);
        expect(res.doc).toEqual({ a: 2, arr: ['x', 'y'], copied: 'v', moved: 'v' });
        expect(orig.a).toBe(1); // immutable
    });

    it('reports errors cleanly on missing paths or failed test', () => {
        const res = applyPatch({ a: 1 }, [
            { op: 'test', path: '/a', value: 99 },
            { op: 'replace', path: '/missing/key', value: 5 },
        ]);
        expect(res.errors.length).toBe(2);
    });
});

describe('Event-Sourced Swipe-Safe State Store', () => {
    function makeHarness() {
        const chat = [
            { is_user: true, mes: 'Hi' },
            { is_user: false, mes: 'Reply A', swipe_id: 0, swipes: ['Reply A', 'Reply B'], swipe_info: [{}, {}] },
        ];
        const meta = {};
        const counterMod = {
            empty: () => ({ count: 0, log: [] }),
            apply: (st, delta) => ({
                state: { count: st.count + (delta.inc || 0), log: [...st.log, delta.label] },
                applied: [delta.label],
                notes: [],
            }),
        };
        const store = createStateStore({
            adapter: {
                getChat: () => chat,
                getMeta: () => meta,
                saveMeta: () => {},
                saveChat: () => {},
            },
            modules: { counter: counterMod },
            journalDepth: 3,
        });
        return { chat, meta, store };
    }

    it('isolates state per swipe and rolls back/reapplies on swipe switch', () => {
        const { chat, store } = makeHarness();
        store.recordEntry(1, { module: 'counter', delta: { inc: 10, label: 'swipe0' }, swipe: 0 });
        expect(store.getState('counter').count).toBe(10);

        // Switch to swipe 1
        chat[1].swipe_id = 1;
        store.invalidateCache();
        expect(store.getState('counter').count).toBe(0);

        store.recordEntry(1, { module: 'counter', delta: { inc: 5, label: 'swipe1' }, swipe: 1 });
        expect(store.getState('counter').count).toBe(5);

        // Switch back to swipe 0
        chat[1].swipe_id = 0;
        store.invalidateCache();
        expect(store.getState('counter').count).toBe(10);
    });

    it('shifts swipe indices down on swipe deletion', () => {
        const { chat, store } = makeHarness();
        store.recordEntry(1, { module: 'counter', delta: { inc: 1, label: 's0' }, swipe: 0 });
        store.recordEntry(1, { module: 'counter', delta: { inc: 2, label: 's1' }, swipe: 1 });
        chat[1].swipe_id = 0;
        store.onSwipeDeleted(chat[1], 0);
        // Old swipe 1 is now swipe 0
        expect(store.getState('counter').count).toBe(2);
    });

    it('distinguishes old-message cleanup (orphan preserved) from tail rewind (dropped)', () => {
        const { chat, store } = makeHarness();
        chat.push({ is_user: false, mes: 'Reply 2', swipe_id: 0 });
        store.recordEntry(1, { module: 'counter', delta: { inc: 10, label: 'm1' }, swipe: 0 });
        store.recordEntry(2, { module: 'counter', delta: { inc: 5, label: 'm2' }, swipe: 0 });
        expect(store.getState('counter').count).toBe(15);

        // Delete older message (index 1) while index 2 still exists -> orphan preserved
        chat.splice(1, 1);
        const rec1 = store.reconcile();
        expect(rec1.orphaned).toBe(1);
        expect(store.getState('counter').count).toBe(15);

        // Now rewind tail message (remaining index 1, which was m2) -> dropped
        chat.splice(1, 1);
        const rec2 = store.reconcile();
        expect(rec2.dropped).toBe(1);
        expect(store.getState('counter').count).toBe(10);
    });

    it('supports 1-click entry undo/redo and checkpoint compaction', () => {
        const { store } = makeHarness();
        const e1 = store.recordEntry(1, { module: 'counter', delta: { inc: 7, label: 'e1' }, swipe: 0 });
        expect(store.getState('counter').count).toBe(7);

        store.toggleEntryDisabled(e1.id, true);
        expect(store.getState('counter').count).toBe(0);
        store.toggleEntryDisabled(e1.id, false);
        expect(store.getState('counter').count).toBe(7);

        // Push beyond journalDepth (3) and compact
        store.recordUserEdit('counter', { delta: { inc: 1, label: 'u1' } });
        store.recordUserEdit('counter', { delta: { inc: 2, label: 'u2' } });
        store.recordUserEdit('counter', { delta: { inc: 3, label: 'u3' } });
        const comp = store.compact();
        expect(comp.compacted).toBe(1);
        expect(store.getState('counter').count).toBe(13);
    });
});
