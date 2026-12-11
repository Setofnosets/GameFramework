/**
 * World & Scene State module:
 * - Time (4 clock formats), Location (+ hierarchy), Weather
 * - PC: outfit, position, visibleCondition, carrying
 * - Object-permanent Cast: presence ('present'|'remote'|'offscreen'), outfit, position, mood, agenda, secret, lastSeenSeq
 * - Threads, Timers, Offscreen Events, Arc/Scene Phases
 * - whoIs unified matching, mergeCharacters, stale-presence auto-eviction, returning-character detection
 * Pure JS — zero DOM/SillyTavern dependencies.
 */

import { deepClone } from '../core/store/json-patch.js';
import { whoIs, namedIn } from '../core/entities/names.js';

function slugKey(name) {
    return String(name || 'char')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '_')
        .replace(/^_|_$/g, '') || 'char';
}

const RESERVED_PC_NAMES = new Set(['pc', 'you', 'user', 'player', 'hero', 'protagonist', '{{user}}']);

export function isPlayerAlias(rawName, ctx = {}) {
    const clean = String(rawName || '').trim().replace(/^\+\s*/, '').toLowerCase();
    if (!clean) return false;
    if (RESERVED_PC_NAMES.has(clean)) return true;
    const extras = [
        ...(Array.isArray(ctx.userNames) ? ctx.userNames : []),
        ctx.userName,
        ctx.pcName,
    ].map(n => String(n || '').trim().toLowerCase()).filter(Boolean);
    return extras.includes(clean);
}

function removeFromList(list, removals) {
    if (!Array.isArray(list) || !Array.isArray(removals) || !removals.length) return list || [];
    const removeIdx = new Set();
    const needles = [];
    for (const r of removals) {
        if (typeof r === 'number' && Number.isInteger(r) && r >= 1 && r <= list.length) {
            removeIdx.add(r - 1);
            continue;
        }
        const s = String(r ?? '').trim();
        if (!s) continue;
        const numMatch = s.match(/^#?(\d+)$/);
        if (numMatch) {
            const idx = Number(numMatch[1]) - 1;
            if (idx >= 0 && idx < list.length) {
                removeIdx.add(idx);
                continue;
            }
        }
        needles.push(s.toLowerCase());
    }
    return list.filter((item, idx) => {
        if (removeIdx.has(idx)) return false;
        const low = String(item || '').toLowerCase().trim();
        return !needles.some(n => low === n || low.includes(n));
    });
}

export const worldModule = {
    id: 'world',
    label: 'World State & Outfits',

    empty() {
        return {
            time: '',
            location: '',
            locationHierarchy: [],
            weather: '',
            arcPhase: 'Setup',
            scenePhase: 'Early Simmer',
            pc: {
                outfit: '',
                position: '',
                visibleCondition: '',
                carrying: [],
            },
            cast: {},
            threads: [],
            seeds: [],
            timers: [],
            offscreenEvents: [],
        };
    },

    /**
     * Merges `fromKey` into `toKey` (used by "Same person as..." newcomer merge picker).
     */
    mergeCharacters(state, fromKey, toKey) {
        const next = deepClone(state || this.empty());
        const src = next.cast[fromKey];
        const dst = next.cast[toKey];
        if (!src || !dst || fromKey === toKey) return next;

        const aliasSet = new Set([...(dst.aliases || []), src.name, ...(src.aliases || [])]);
        aliasSet.delete(dst.name);
        dst.aliases = [...aliasSet];
        for (const f of ['outfit', 'position', 'mood', 'agenda', 'secret']) {
            if (!dst[f] && src[f]) dst[f] = src[f];
        }
        if (src.presence === 'present') dst.presence = 'present';
        dst.lastSeenSeq = Math.max(dst.lastSeenSeq || 0, src.lastSeenSeq || 0);
        dst.unannounced = false;
        delete next.cast[fromKey];
        return next;
    },

    apply(prevState, delta, ctx = {}) {
        let state = deepClone(prevState || this.empty());
        if (!Array.isArray(state.seeds)) state.seeds = [];
        const applied = [];
        const notes = [];
        if (!delta || typeof delta !== 'object') return { state, applied, notes };

        const seq = ctx.seq || 0;
        const staleAfter = ctx.config?.world?.staleAfterTurns ?? 8;
        const maxThreads = ctx.config?.world?.maxThreads ?? 4;
        const maxSeeds = ctx.config?.world?.maxSeeds ?? 6;
        const maxTimers = ctx.config?.world?.maxTimers ?? 3;
        const maxOffscreen = ctx.config?.world?.maxOffscreen ?? 4;

        // Full user-edit replacement
        if (delta.replaceWorld && typeof delta.replaceWorld === 'object') {
            const rw = delta.replaceWorld;
            const next = this.empty();
            for (const f of ['time', 'location', 'weather', 'arcPhase', 'scenePhase']) {
                next[f] = typeof rw[f] === 'string' ? rw[f].trim() : state[f];
            }
            next.locationHierarchy = Array.isArray(rw.locationHierarchy)
                ? rw.locationHierarchy.map(String).filter(Boolean)
                : state.locationHierarchy;
            next.pc = rw.pc && typeof rw.pc === 'object'
                ? {
                    outfit: String(rw.pc.outfit || '').trim(),
                    position: String(rw.pc.position || '').trim(),
                    visibleCondition: String(rw.pc.visibleCondition || '').trim(),
                    carrying: Array.isArray(rw.pc.carrying) ? rw.pc.carrying.map(String).filter(Boolean) : [],
                }
                : state.pc;
            next.cast = rw.cast && typeof rw.cast === 'object' ? deepClone(rw.cast) : state.cast;
            next.threads = Array.isArray(rw.threads) ? rw.threads.map(s => String(s || '').trim()).filter(Boolean) : state.threads;
            next.seeds = Array.isArray(rw.seeds) ? rw.seeds.map(s => String(s || '').trim()).filter(Boolean) : state.seeds;
            next.timers = Array.isArray(rw.timers) ? rw.timers.map(s => String(s || '').trim()).filter(Boolean) : state.timers;
            next.offscreenEvents = Array.isArray(rw.offscreenEvents) ? rw.offscreenEvents.map(s => String(s || '').trim()).filter(Boolean) : state.offscreenEvents;
            return { state: next, applied: ['Replaced world state'], notes };
        }

        // "Keep separate" on the newcomer picker: the newcomer is a distinct person.
        if (delta.dismissNewcomer) {
            const rec = state.cast[delta.dismissNewcomer];
            if (rec) rec.unannounced = false;
            return { state, applied: rec ? [`Kept ${rec.name} separate`] : [], notes };
        }

        // Special merge op
        if (delta.merge && delta.merge.fromKey && delta.merge.toKey) {
            return {
                state: this.mergeCharacters(state, delta.merge.fromKey, delta.merge.toKey),
                applied: [`Merged ${delta.merge.fromKey} -> ${delta.merge.toKey}`],
                notes,
            };
        }

        // Remove cast member(s) from scene -> offscreen
        if (delta.removeCastFromScene) {
            const targets = Array.isArray(delta.removeCastFromScene)
                ? delta.removeCastFromScene
                : [delta.removeCastFromScene];
            for (const t of targets) {
                const raw = String(t || '').trim();
                if (!raw) continue;
                const k = state.cast[raw] ? raw : whoIs(state.cast, raw, { nickname: true });
                if (k && state.cast[k]) {
                    state.cast[k].presence = 'offscreen';
                    applied.push(`Offscreen ${state.cast[k].name}`);
                }
            }
        }

        // Scene-level scalars
        for (const field of ['time', 'location', 'weather', 'arcPhase', 'scenePhase']) {
            if (typeof delta[field] === 'string' && delta[field].trim()) {
                state[field] = delta[field].trim();
                applied.push(`${field}: ${state[field]}`);
            }
        }
        if (Array.isArray(delta.locationHierarchy)) {
            state.locationHierarchy = delta.locationHierarchy.map(String).filter(Boolean);
        }

        // PC updates
        if (delta.pc && typeof delta.pc === 'object') {
            for (const f of ['outfit', 'position', 'visibleCondition']) {
                if (typeof delta.pc[f] === 'string' && delta.pc[f].trim()) {
                    state.pc[f] = delta.pc[f].trim();
                    applied.push(`PC.${f}`);
                }
            }
            if (Array.isArray(delta.pc.carrying)) {
                state.pc.carrying = delta.pc.carrying.map(String).filter(Boolean);
                applied.push('PC.carrying');
            }
        }

        // Scene presence list (here / remote)
        const presentSet = new Set();
        const remoteSet = new Set();
        if (delta.scene && typeof delta.scene === 'object') {
            const ensureCast = (rawName, presence) => {
                const isNew = String(rawName || '').trim().startsWith('+');
                const clean = String(rawName || '').trim().replace(/^\+\s*/, '');
                if (!clean) return null;
                if (ctx.source !== 'user' && isPlayerAlias(clean, ctx)) {
                    notes.push(`Skipped player alias "${clean}" from scene cast`);
                    return null;
                }
                let key = whoIs(state.cast, clean, { nickname: true });
                if (!key) {
                    key = slugKey(clean);
                    while (state.cast[key]) key += '_2';
                    state.cast[key] = {
                        name: clean,
                        aliases: [],
                        presence,
                        outfit: '',
                        position: '',
                        mood: '',
                        agenda: '',
                        secret: '',
                        lastSeenSeq: seq,
                        unannounced: !isNew && Object.keys(state.cast).length > 0,
                    };
                    applied.push(`+${clean} (${presence})`);
                } else {
                    state.cast[key].presence = presence;
                    state.cast[key].lastSeenSeq = seq;
                }
                return key;
            };
            if (Array.isArray(delta.scene.here)) {
                for (const n of delta.scene.here) {
                    const k = ensureCast(n, 'present');
                    if (k) presentSet.add(k);
                }
            }
            if (Array.isArray(delta.scene.remote)) {
                for (const n of delta.scene.remote) {
                    const k = ensureCast(n, 'remote');
                    if (k) remoteSet.add(k);
                }
            }
            // Anyone previously present/remote not listed moves to offscreen
            if (Array.isArray(delta.scene.here) || Array.isArray(delta.scene.remote)) {
                for (const [k, rec] of Object.entries(state.cast)) {
                    if (!presentSet.has(k) && !remoteSet.has(k) && rec.presence !== 'offscreen') {
                        rec.presence = 'offscreen';
                    }
                }
            }
        }

        // Per-cast attribute updates
        if (delta.cast && typeof delta.cast === 'object') {
            const entries = Array.isArray(delta.cast)
                ? delta.cast
                : Object.entries(delta.cast).map(([name, vals]) => ({ name, ...(vals || {}) }));
            for (const item of entries) {
                const rawName = String(item?.name || '').trim();
                if (!rawName) continue;
                const isNew = rawName.startsWith('+');
                const clean = rawName.replace(/^\+\s*/, '');
                if (ctx.source !== 'user' && isPlayerAlias(clean, ctx)) {
                    if (typeof item.outfit === 'string' && item.outfit.trim() && !state.pc.outfit) {
                        state.pc.outfit = item.outfit.trim();
                    }
                    if (typeof item.position === 'string' && item.position.trim() && !state.pc.position) {
                        state.pc.position = item.position.trim();
                    }
                    notes.push(`Redirected player alias "${clean}" to PC`);
                    continue;
                }
                let key = whoIs(state.cast, clean, { nickname: true });
                if (!key) {
                    key = slugKey(clean);
                    while (state.cast[key]) key += '_2';
                    state.cast[key] = {
                        name: clean,
                        aliases: [],
                        presence: item.presence || 'present',
                        outfit: '',
                        position: '',
                        mood: '',
                        agenda: '',
                        secret: '',
                        lastSeenSeq: seq,
                        unannounced: !isNew && Object.keys(state.cast).length > 0,
                    };
                }
                let rec = state.cast[key];
                if (item.presence && ['present', 'remote', 'offscreen'].includes(item.presence)) {
                    rec.presence = item.presence;
                }
                for (const f of ['outfit', 'position', 'mood', 'agenda', 'secret']) {
                    if (typeof item[f] === 'string' && item[f].trim()) {
                        rec[f] = item[f].trim();
                        applied.push(`${rec.name}.${f}`);
                    }
                }
                // Alias twin auto-adoption
                const incomingAliases = [
                    ...(Array.isArray(item.aliases) ? item.aliases : []),
                    ...(typeof item.alias === 'string' ? [item.alias] : []),
                ].map(a => String(a || '').trim()).filter(Boolean);
                if (incomingAliases.length) {
                    const aliasSet = new Set(rec.aliases || []);
                    for (const al of incomingAliases) {
                        if (al.toLowerCase() !== rec.name.toLowerCase()) aliasSet.add(al);
                    }
                    rec.aliases = [...aliasSet];
                    for (const al of incomingAliases) {
                        const others = Object.fromEntries(Object.entries(state.cast).filter(([k]) => k !== key));
                        const twinKey = others[al] ? al : whoIs(others, al, { nickname: true });
                        if (twinKey && state.cast[twinKey]) {
                            state = this.mergeCharacters(state, twinKey, key);
                            rec = state.cast[key];
                            notes.push(`Auto-merged alias twin ${twinKey} into ${key}`);
                        }
                    }
                }
                rec.lastSeenSeq = seq;
            }
        }

        // Stale presence auto-eviction when no explicit scene list was sent
        if (!delta.scene && seq > 0 && staleAfter > 0) {
            for (const rec of Object.values(state.cast)) {
                if (rec.presence !== 'offscreen' && (seq - (rec.lastSeenSeq || 0)) >= staleAfter) {
                    rec.presence = 'offscreen';
                    notes.push(`Auto-evicted stale cast member ${rec.name} to offscreen`);
                }
            }
        }

        // Lists: threads, seeds, timers, offscreenEvents
        if (Array.isArray(delta.threadsAdd)) {
            for (const t of delta.threadsAdd) {
                const s = String(t || '').trim();
                if (s && !state.threads.includes(s)) state.threads.push(s);
            }
            state.threads = state.threads.slice(-maxThreads);
        }
        if (Array.isArray(delta.threadsRemove)) {
            state.threads = removeFromList(state.threads, delta.threadsRemove);
        }
        if (Array.isArray(delta.seeds)) {
            state.seeds = delta.seeds.map(s => String(s || '').trim()).filter(Boolean).slice(-maxSeeds);
        }
        if (Array.isArray(delta.seedsAdd)) {
            for (const sd of delta.seedsAdd) {
                const s = String(sd || '').trim();
                if (s && !state.seeds.includes(s)) state.seeds.push(s);
            }
            state.seeds = state.seeds.slice(-maxSeeds);
        }
        if (Array.isArray(delta.seedsRemove)) {
            state.seeds = removeFromList(state.seeds, delta.seedsRemove);
        }
        if (Array.isArray(delta.timersRemove)) {
            state.timers = removeFromList(state.timers, delta.timersRemove);
        }
        if (Array.isArray(delta.timers)) {
            const incoming = delta.timers.map(s => String(s || '').trim()).filter(Boolean);
            if (delta.replaceTimers) {
                state.timers = incoming.slice(0, maxTimers);
            } else {
                for (const t of incoming) {
                    const colonIdx = t.indexOf(':');
                    const prefix = colonIdx > 0 ? t.slice(0, colonIdx).trim().toLowerCase() : '';
                    let matched = false;
                    if (prefix) {
                        const existingIdx = state.timers.findIndex(ex => {
                            const exColon = ex.indexOf(':');
                            return exColon > 0 && ex.slice(0, exColon).trim().toLowerCase() === prefix;
                        });
                        if (existingIdx !== -1) {
                            state.timers[existingIdx] = t;
                            matched = true;
                        }
                    }
                    if (!matched && !state.timers.includes(t)) {
                        state.timers.push(t);
                    }
                }
                state.timers = state.timers.slice(-maxTimers);
            }
        }
        if (Array.isArray(delta.offscreenAdd)) {
            for (const o of delta.offscreenAdd) {
                const s = String(o || '').trim();
                if (s && !state.offscreenEvents.includes(s)) state.offscreenEvents.push(s);
            }
            state.offscreenEvents = state.offscreenEvents.slice(-maxOffscreen);
        }

        return { state, applied, notes };
    },

    projectForPrompt(state, ctx = {}) {
        if (!state) return null;
        const notebookOn = Boolean(ctx.config?.modules?.notebook || ctx.notebookEnabled);
        const sceneOnly = ctx.config?.world?.detail === 'scene';
        const lines = [];
        const compactLines = [];

        const header = [
            state.time && `Time: ${state.time}`,
            state.location && `Location: ${state.location}`,
            state.weather && `Weather: ${state.weather}`,
        ].filter(Boolean).join(' | ');
        if (header) {
            lines.push(header);
            compactLines.push(header);
        }
        if (!sceneOnly && (state.arcPhase || state.scenePhase)) {
            lines.push(`Pacing: ${state.arcPhase || 'Setup'} / ${state.scenePhase || 'Early Simmer'}`);
        }

        const pcParts = [
            state.pc?.outfit && `Outfit: ${state.pc.outfit}`,
            state.pc?.position && `Position: ${state.pc.position}`,
            state.pc?.visibleCondition && `Condition: ${state.pc.visibleCondition}`,
            state.pc?.carrying?.length && `Carrying: ${state.pc.carrying.join(', ')}`,
        ].filter(Boolean);
        if (pcParts.length) {
            const pcLine = `${ctx.userName || '{{user}}'}: ${pcParts.join(' | ')}`;
            lines.push(pcLine);
            compactLines.push(pcLine);
        }

        const present = [];
        const remote = [];
        const offscreen = [];
        for (const [k, c] of Object.entries(state.cast || {})) {
            if (c.presence === 'present') present.push([k, c]);
            else if (c.presence === 'remote') remote.push([k, c]);
            else offscreen.push([k, c]);
        }

        const fmtCast = (c, compact = false) => {
            const bits = [
                c.outfit && `Outfit: ${c.outfit}`,
                c.position && `Pos: ${c.position}`,
                c.mood && `Mood: ${c.mood}`,
                !compact && c.agenda && `Agenda: ${c.agenda}`,
                !compact && !notebookOn && c.secret && `Secret: ${c.secret}`,
            ].filter(Boolean);
            return `- ${c.name}${bits.length ? ` (${bits.join('; ')})` : ''}`;
        };

        if (present.length) {
            lines.push('Present:', ...present.map(([, c]) => fmtCast(c, sceneOnly)));
            compactLines.push('Present:', ...present.map(([, c]) => fmtCast(c, true)));
        }
        if (remote.length) {
            lines.push('Remote:', ...remote.map(([, c]) => fmtCast(c, true)));
            compactLines.push('Remote:', ...remote.map(([, c]) => fmtCast(c, true)));
        }

        // Returning offscreen characters mentioned in recent text
        if (!sceneOnly && offscreen.length && ctx.recentText) {
            const offMap = Object.fromEntries(offscreen);
            const mentioned = namedIn(ctx.recentText, offMap);
            if (mentioned.length) {
                lines.push('Returning/Mentioned:', ...mentioned.map(k => fmtCast(offMap[k], true)));
            }
        }

        if (!sceneOnly && state.threads?.length) lines.push(`Active Threads: ${state.threads.join(' | ')}`);
        if (!sceneOnly && !notebookOn && state.seeds?.length) lines.push(`Seeds: ${state.seeds.join(' | ')}`);
        if (state.timers?.length) {
            lines.push(`Timers: ${state.timers.join(' | ')}`);
            compactLines.push(`Timers: ${state.timers.join(' | ')}`);
        }
        if (!sceneOnly && state.offscreenEvents?.length) lines.push(`Offscreen: ${state.offscreenEvents.join(' | ')}`);

        if (!lines.length) return null;
        return {
            fullText: `<World_State>\n${lines.join('\n')}\n</World_State>`,
            compactText: `<World_State>\n${compactLines.join('\n')}\n</World_State>`,
            minimalText: header ? `<World_State>${header}</World_State>` : undefined,
        };
    },
};
