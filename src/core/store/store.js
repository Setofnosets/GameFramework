/**
 * Event-sourced, swipe-safe JSON state store.
 *
 * State = checkpoint.modules[moduleId] + replay(activeEntries(moduleId) in seq order).
 * Pure apart from the injected adapter — runs identically in Node/Vitest and SillyTavern.
 */

import { applyPatch, deepClone } from './json-patch.js';

const ROOT_VERSION = 1;

function randomUid() {
    return 'gf_' + Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
}

function currentSwipe(msg) {
    return typeof msg?.swipe_id === 'number' ? msg.swipe_id : 0;
}

function emptyRoot() {
    return {
        v: ROOT_VERSION,
        seqCounter: 1,
        entryCounter: 1,
        checkpoint: { seq: 0, modules: {} },
        journal: [],
        swipeOf: {},
    };
}

/**
 * @param {{
 *   adapter: {
 *     getChat: () => any[],
 *     getMeta: () => object|null,
 *     saveMeta: () => void,
 *     saveChat?: () => void,
 *     getUserNames?: () => string[],
 *     applyContext?: (moduleId: string) => object,
 *   },
 *   modules?: Record<string, {
 *     empty: () => object,
 *     apply?: (state: object, delta: any, ctx: object) => { state: object, applied?: any[], notes?: string[] },
 *   }>,
 *   journalDepth?: number | (() => number),
 *   rootKey?: string,
 * }} opts
 */
export function createStateStore({
    adapter,
    modules = {},
    journalDepth = 200,
    rootKey = 'game_framework_state',
}) {
    const registry = { ...modules };
    const memo = new Map();
    const listeners = new Set();

    function notify(event = { type: 'change' }) {
        for (const fn of listeners) {
            try { fn(event); } catch (e) { console.error('[GameFramework] store listener error:', e); }
        }
    }

    function root() {
        const meta = adapter.getMeta();
        if (!meta) return null;
        let r = meta[rootKey];
        if (!r || typeof r !== 'object' || r.v !== ROOT_VERSION) {
            meta[rootKey] = emptyRoot();
            r = meta[rootKey];
        } else {
            const d = emptyRoot();
            for (const k of Object.keys(d)) {
                if (r[k] === undefined) r[k] = d[k];
            }
            if (!Array.isArray(r.journal)) r.journal = [];
        }
        return r;
    }

    function changed({ chat = false, event = { type: 'change' } } = {}) {
        memo.clear();
        adapter.saveMeta();
        if (chat && adapter.saveChat) adapter.saveChat();
        notify(event);
    }

    function chat() {
        return adapter.getChat() || [];
    }

    function stamp(msg) {
        const r = root();
        if (!msg || !r) return null;
        if (!msg.extra || typeof msg.extra !== 'object') msg.extra = {};
        let dirty = false;
        let { gf_uid: uid, gf_seq: seq } = msg.extra;
        if (!uid || typeof seq !== 'number') {
            uid = randomUid();
            seq = r.seqCounter++;
            dirty = true;
        }
        if (msg.extra.gf_uid !== uid || msg.extra.gf_seq !== seq) {
            msg.extra.gf_uid = uid;
            msg.extra.gf_seq = seq;
            dirty = true;
        }
        if (Array.isArray(msg.swipe_info)) {
            for (const info of msg.swipe_info) {
                if (!info || typeof info !== 'object') continue;
                if (!info.extra || typeof info.extra !== 'object') info.extra = {};
                if (info.extra.gf_uid !== uid || info.extra.gf_seq !== seq) {
                    info.extra.gf_uid = uid;
                    info.extra.gf_seq = seq;
                    dirty = true;
                }
            }
        }
        r.swipeOf[uid] = currentSwipe(msg);
        return { uid, seq, dirty };
    }

    function stampAll() {
        let dirty = false;
        for (const msg of chat()) {
            if (!msg || msg.is_user) continue;
            const s = stamp(msg);
            if (s && s.dirty) dirty = true;
        }
        if (dirty) changed({ chat: true, event: { type: 'stamp' } });
        return dirty;
    }

    function presentMessages() {
        const map = new Map();
        chat().forEach((msg, index) => {
            const uid = msg?.extra?.gf_uid;
            if (uid) {
                map.set(uid, {
                    index,
                    msg,
                    seq: msg.extra.gf_seq,
                    swipe: currentSwipe(msg),
                });
            }
        });
        return map;
    }

    function sortJournal(r) {
        r.journal.sort((a, b) => (a.seq - b.seq) || (a.n - b.n));
    }

    function activeEntries(moduleId) {
        const r = root();
        if (!r) return [];
        const present = presentMessages();
        return r.journal.filter(e => {
            if (moduleId && e.module !== moduleId) return false;
            if (e.disabled) return false;
            if (e.source === 'user' || e.orphan) return true;
            const p = present.get(e.uid);
            return Boolean(p) && p.swipe === e.swipe;
        });
    }

    function entryProse(e, present) {
        if (e.source === 'user' || e.orphan) return '';
        const p = present.get(e.uid);
        if (!p) return '';
        const msg = p.msg;
        const own = Array.isArray(msg.swipes) && typeof msg.swipes[p.swipe] === 'string'
            ? msg.swipes[p.swipe]
            : msg.mes;
        return String(own || '');
    }

    function applyEntryToState(moduleId, state, entry, present) {
        const mod = registry[moduleId];
        if (!mod) return { state, applied: [], notes: [] };
        const extra = (adapter.applyContext && adapter.applyContext(moduleId)) || {};
        const ctx = {
            ...extra,
            seq: entry.seq,
            userNames: (adapter.getUserNames && adapter.getUserNames()) || [],
            prose: entryProse(entry, present),
            source: entry.source,
        };
        if (entry.ops && Array.isArray(entry.ops)) {
            const patched = applyPatch(state, entry.ops);
            return { state: patched.doc, applied: patched.applied, notes: patched.errors };
        }
        if (typeof mod.apply === 'function' && entry.delta !== undefined) {
            return mod.apply(state, entry.delta, ctx);
        }
        return { state, applied: [], notes: [] };
    }

    /** State of a module as it was just before everything recorded at `seq` or later. */
    function getStateBefore(moduleId, seq) {
        const mod = registry[moduleId];
        const r = root();
        if (!mod || !r) return mod ? mod.empty() : null;
        const present = presentMessages();
        let state = r.checkpoint?.modules?.[moduleId] ? deepClone(r.checkpoint.modules[moduleId]) : mod.empty();
        for (const e of activeEntries(moduleId)) {
            if (e.seq >= seq) continue;
            state = applyEntryToState(moduleId, state, e, present).state;
        }
        return state;
    }

    function getState(moduleId) {
        const mod = registry[moduleId];
        if (!mod) return null;
        if (memo.has(moduleId)) return memo.get(moduleId);

        const r = root();
        const base = r?.checkpoint?.modules?.[moduleId]
            ? deepClone(r.checkpoint.modules[moduleId])
            : mod.empty();

        if (!r) {
            memo.set(moduleId, base);
            return base;
        }

        const present = presentMessages();
        const entries = activeEntries(moduleId);
        let state = base;
        for (const e of entries) {
            const res = applyEntryToState(moduleId, state, e, present);
            state = res.state;
        }
        memo.set(moduleId, state);
        return state;
    }

    function getAllState() {
        const out = {};
        for (const id of Object.keys(registry)) {
            out[id] = getState(id);
        }
        return out;
    }

    /**
     * Records a Clerk or system update tied to a specific message & swipe.
     * Replaces any previous entry for the same (uid, swipe, module, source), except user edits and `replace: false` entries, which accumulate.
     */
    function recordEntry(msgIndex, {
        module,
        delta,
        ops,
        summary = '',
        notes = [],
        raw = null,
        swipe,
        source = 'clerk',
        replace = true,
    }) {
        const r = root();
        const msg = chat()[msgIndex];
        if (!r || !msg) return null;
        const s = stamp(msg);
        if (!s) return null;
        const targetSwipe = typeof swipe === 'number' ? swipe : currentSwipe(msg);
        r.swipeOf[s.uid] = currentSwipe(msg);

        // Clerk/system entries replace the previous one for the same (uid, swipe, module).
        // User edits accumulate instead: two manual edits on the same message must both survive,
        // and they take a fresh seq so a later Clerk re-run on that message can't override them.
        const isUserEdit = source === 'user';
        if (!isUserEdit && replace) {
            r.journal = r.journal.filter(
                e => !(e.uid === s.uid && e.swipe === targetSwipe && e.module === module && e.source === source)
            );
        }

        const entry = {
            id: `e_${r.entryCounter}`,
            n: r.entryCounter++,
            uid: s.uid,
            seq: isUserEdit ? r.seqCounter++ : s.seq,
            swipe: targetSwipe,
            module,
            source,
            delta: delta !== undefined ? deepClone(delta) : undefined,
            ops: Array.isArray(ops) ? deepClone(ops) : undefined,
            summary: String(summary || ''),
            notes: Array.isArray(notes) ? [...notes] : [],
            raw,
            disabled: false,
            orphan: false,
            at: Date.now(),
        };
        r.journal.push(entry);
        sortJournal(r);
        changed({ chat: s.dirty, event: { type: 'record', module, entry } });
        return entry;
    }

    /**
     * Records a user manual edit that survives swipes.
     */
    function recordUserEdit(module, { delta, ops, summary = 'Manual edit' }) {
        const r = root();
        if (!r) return null;
        const entry = {
            id: `e_${r.entryCounter}`,
            n: r.entryCounter++,
            uid: null,
            seq: r.seqCounter++,
            swipe: 0,
            module,
            source: 'user',
            delta: delta !== undefined ? deepClone(delta) : undefined,
            ops: Array.isArray(ops) ? deepClone(ops) : undefined,
            summary,
            notes: [],
            raw: null,
            disabled: false,
            orphan: false,
            at: Date.now(),
        };
        r.journal.push(entry);
        sortJournal(r);
        changed({ event: { type: 'user_edit', module, entry } });
        return entry;
    }

    function toggleEntryDisabled(entryId, disabled) {
        const r = root();
        if (!r) return false;
        const e = r.journal.find(x => x.id === entryId);
        if (!e) return false;
        e.disabled = typeof disabled === 'boolean' ? disabled : !e.disabled;
        changed({ event: { type: 'toggle', entryId, disabled: e.disabled } });
        return true;
    }

    /** Active journal entries of a module, in replay order. */
    function getActiveEntries(moduleId) {
        return activeEntries(moduleId);
    }

    /** Removes the entries of a module that match `predicate`. Returns how many were removed. */
    function dropEntries(moduleId, predicate) {
        const r = root();
        if (!r) return 0;
        const next = r.journal.filter(e => !(e.module === moduleId && predicate(e)));
        const dropped = r.journal.length - next.length;
        if (dropped) {
            r.journal = next;
            changed({ event: { type: 'drop', module: moduleId, dropped } });
        }
        return dropped;
    }

    /** Re-attaches matching entries of a module to another message (and its current swipe). */
    function moveEntries(moduleId, predicate, msgIndex) {
        const r = root();
        const msg = chat()[msgIndex];
        if (!r || !msg) return 0;
        const hits = r.journal.filter(e => e.module === moduleId && predicate(e));
        if (!hits.length) return 0;
        const s = stamp(msg);
        for (const e of hits) {
            e.uid = s.uid;
            e.seq = s.seq;
            e.swipe = currentSwipe(msg);
        }
        sortJournal(r);
        changed({ chat: s.dirty, event: { type: 'move', module: moduleId, moved: hits.length } });
        return hits.length;
    }

    /**
     * Pulls message-independent edits of a module back to `seq`, so an entry recorded next on a
     * message with that seq is replayed after them instead of being hidden underneath.
     */
    function settleUserEdits(moduleId, seq) {
        const r = root();
        if (!r) return;
        let touched = false;
        for (const e of r.journal) {
            if (e.module === moduleId && e.source === 'user' && e.seq > seq) {
                e.seq = seq;
                touched = true;
            }
        }
        if (touched) {
            sortJournal(r);
            memo.clear();
        }
    }

    function getMessageEntries(uid, swipe) {
        const r = root();
        if (!r || !uid) return [];
        return r.journal.filter(e => e.uid === uid && e.swipe === swipe && !e.orphan);
    }

    /**
     * Reconciles journal against current chat:
     * - Deleted old message (seq < maxPresentSeq): active swipe's entry becomes orphan: true (preserved).
     * - Rewound tail message (seq >= maxPresentSeq): entries dropped.
     */
    function reconcile() {
        const r = root();
        if (!r) return { orphaned: 0, dropped: 0 };
        const present = presentMessages();
        let maxSeq = 0;
        for (const p of present.values()) {
            if (p.seq > maxSeq) maxSeq = p.seq;
            r.swipeOf[p.msg.extra.gf_uid] = p.swipe;
        }

        let orphaned = 0;
        let dropped = 0;
        const next = [];
        for (const e of r.journal) {
            if (e.source === 'user' || e.orphan) {
                next.push(e);
                continue;
            }
            if (present.has(e.uid)) {
                next.push(e);
                continue;
            }
            if (maxSeq > 0 && e.seq < maxSeq) {
                const lastSwipe = r.swipeOf[e.uid] ?? 0;
                if (e.swipe === lastSwipe) {
                    e.orphan = true;
                    next.push(e);
                    orphaned++;
                } else {
                    dropped++;
                }
            } else {
                dropped++;
            }
        }
        if (orphaned > 0 || dropped > 0) {
            r.journal = next;
            changed({ event: { type: 'reconcile', orphaned, dropped } });
        } else {
            memo.clear();
        }
        return { orphaned, dropped };
    }

    /**
     * Handles SillyTavern swipe deletion: drops entries for deletedSwipeIndex and shifts higher swipe indices down.
     */
    function onSwipeDeleted(msg, deletedSwipeIndex) {
        const r = root();
        const uid = msg?.extra?.gf_uid;
        if (!r || !uid || typeof deletedSwipeIndex !== 'number') return false;
        let touched = false;
        const next = [];
        for (const e of r.journal) {
            if (e.uid !== uid || e.source === 'user' || e.orphan) {
                next.push(e);
                continue;
            }
            if (e.swipe === deletedSwipeIndex) {
                touched = true;
                continue;
            }
            if (e.swipe > deletedSwipeIndex) {
                e.swipe -= 1;
                touched = true;
            }
            next.push(e);
        }
        if (touched) {
            r.journal = next;
            changed({ event: { type: 'swipe_deleted', uid, deletedSwipeIndex } });
        }
        return touched;
    }

    /**
     * Folds entries beyond journalDepth into checkpoint.modules and returns archived entries for optional .json.gz offload.
     */
    function compact() {
        const r = root();
        if (!r) return { compacted: 0, archived: [] };
        const limit = typeof journalDepth === 'function' ? journalDepth() : journalDepth;
        if (r.journal.length <= limit) return { compacted: 0, archived: [] };

        const cut = r.journal.length - limit;
        const toFold = r.journal.slice(0, cut);
        const remaining = r.journal.slice(cut);
        const present = presentMessages();

        for (const e of toFold) {
            if (e.disabled) continue;
            const mod = registry[e.module];
            if (!mod) continue;
            const isActive = e.source === 'user' || e.orphan || (present.has(e.uid) && present.get(e.uid).swipe === e.swipe);
            if (!isActive) continue;
            const prev = r.checkpoint.modules[e.module]
                ? deepClone(r.checkpoint.modules[e.module])
                : mod.empty();
            const res = applyEntryToState(e.module, prev, e, present);
            r.checkpoint.modules[e.module] = res.state;
            if (e.seq > r.checkpoint.seq) r.checkpoint.seq = e.seq;
        }

        r.journal = remaining;
        changed({ event: { type: 'compact', count: toFold.length } });
        return { compacted: toFold.length, archived: toFold };
    }

    function registerModule(id, def) {
        registry[id] = def;
        memo.clear();
    }

    function subscribe(fn) {
        listeners.add(fn);
        return () => listeners.delete(fn);
    }

    function invalidateCache() {
        memo.clear();
    }

    return {
        stamp,
        stampAll,
        getState,
        getStateBefore,
        getAllState,
        getActiveEntries,
        dropEntries,
        moveEntries,
        settleUserEdits,
        recordEntry,
        recordUserEdit,
        toggleEntryDisabled,
        getMessageEntries,
        reconcile,
        onSwipeDeleted,
        compact,
        registerModule,
        subscribe,
        invalidateCache,
        getRoot: root,
    };
}
