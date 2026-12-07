/**
 * Dungeon Reality, Two-Pass Map Architect Validation, Atomic Idempotent Transactions
 * with Causality Locks, and Clock-Driven Map Evolution.
 * Pure JS — zero DOM/SillyTavern dependencies.
 */

import { deepClone } from '../store/json-patch.js';
import { diffTimeHours } from '../time/clock.js';

export const ASSET_TYPES = ['CREATURE', 'GROUP', 'TRAP', 'HAZARD', 'ALARM', 'LOOT', 'OBJECT', 'BARRIER', 'BUILDING'];

export const MAX_MAP_DEPTH = 3;

export function createEmptySite({
    id = 'site_1',
    name = 'Uncharted Site',
    scale = 'dungeon',
    parentSiteId = null,
    parentAreaId = null,
    depth = 0,
} = {}) {
    return {
        id: String(id),
        name: String(name),
        scale,
        parentSiteId: parentSiteId ? String(parentSiteId) : null,
        parentAreaId: parentAreaId ? String(parentAreaId) : null,
        depth: Math.max(0, Math.min(MAX_MAP_DEPTH, Number(depth) || 0)),
        areas: {},
        assets: {},
        activeAreaId: null,
        openThreads: [],
        accumulatedBacklogHours: 0,
        lastEvolutionTime: '',
        appliedOpIds: [],
        revealAll: false,
    };
}

/**
 * Pass 1 Validator: locks area topology, ensures reciprocal connections, and verifies reachability.
 */
export function validateTopology(raw = {}) {
    const areas = {};
    const rawAreas = Array.isArray(raw.areas) ? raw.areas : Object.values(raw.areas || {});
    if (!rawAreas.length) return { ok: false, error: 'Topology must contain at least one area', site: null };

    for (let i = 0; i < rawAreas.length; i++) {
        const a = rawAreas[i];
        const id = String(a?.id || `area_${i + 1}`);
        areas[id] = {
            id,
            name: String(a?.name || id),
            kind: String(a?.kind || 'chamber'),
            description: String(a?.description || ''),
            playerKnowledge: ['UNREVEALED', 'DISCOVERED', 'VISITED'].includes(a?.playerKnowledge)
                ? a.playerKnowledge
                : (i === 0 ? 'VISITED' : 'UNREVEALED'),
            connections: [],
        };
    }

    // Build reciprocal connections
    for (const a of rawAreas) {
        const fromId = String(a?.id || '');
        if (!areas[fromId]) continue;
        for (const c of a.connections || []) {
            const toId = typeof c === 'string' ? c : String(c?.to || '');
            if (!areas[toId] || toId === fromId) continue;
            const door = typeof c === 'object' ? String(c.door || '') : '';
            const locked = typeof c === 'object' ? Boolean(c.locked) : false;
            if (!areas[fromId].connections.some(x => x.to === toId)) {
                areas[fromId].connections.push({ to: toId, door, locked });
            }
            if (!areas[toId].connections.some(x => x.to === fromId)) {
                areas[toId].connections.push({ to: fromId, door, locked });
            }
        }
    }

    const entryId = raw.activeAreaId && areas[raw.activeAreaId]
        ? raw.activeAreaId
        : Object.keys(areas)[0];

    // BFS reachability check
    const visited = new Set([entryId]);
    const queue = [entryId];
    while (queue.length) {
        const cur = queue.shift();
        for (const c of areas[cur].connections) {
            if (!visited.has(c.to)) {
                visited.add(c.to);
                queue.push(c.to);
            }
        }
    }
    const unreachable = Object.keys(areas).filter(k => !visited.has(k));
    if (unreachable.length) {
        return { ok: false, error: `Unreachable areas in topology: ${unreachable.join(', ')}`, site: null };
    }

    const site = createEmptySite({ id: raw.id || 'site_1', name: raw.name || 'Mapped Site', scale: raw.scale || 'dungeon' });
    site.areas = areas;
    site.activeAreaId = entryId;
    return { ok: true, error: null, site };
}

/**
 * Pass 2 Validator: places assets strictly into locked topology areas without altering geometry.
 */
export function validateAndMergeAssets(lockedSite, rawAssets = []) {
    const site = deepClone(lockedSite);
    const rejected = [];
    const list = Array.isArray(rawAssets) ? rawAssets : Object.values(rawAssets || {});

    for (let i = 0; i < list.length; i++) {
        const a = list[i];
        const areaId = String(a?.areaId || '');
        if (!site.areas[areaId]) {
            rejected.push(`Asset "${a?.name || i}" references unknown area "${areaId}"`);
            continue;
        }
        const id = String(a.id || `asset_${Object.keys(site.assets).length + 1}`);
        const type = ASSET_TYPES.includes(a.type) ? a.type : 'OBJECT';
        const areaKnown = site.areas[areaId].playerKnowledge !== 'UNREVEALED';
        site.assets[id] = {
            id,
            areaId,
            type,
            name: String(a.name || type),
            count: Math.max(1, Number(a.count) || 1),
            status: ['ACTIVE', 'DESTROYED', 'DEAD', 'LOOTED'].includes(a.status) ? a.status : 'ACTIVE',
            cause: String(a.cause || ''),
            actor: String(a.actor || ''),
            playerKnowledge: areaKnown && ['UNREVEALED', 'SUSPECTED', 'KNOWN'].includes(a.playerKnowledge)
                ? a.playerKnowledge
                : 'UNREVEALED',
        };
    }

    return { site, rejected };
}

/**
 * Atomic Idempotent Map Updater Transactions with Causality Lock.
 */
export function applyMapTransactions(prevSite, ops = [], { isUser = false } = {}) {
    const site = deepClone(prevSite);
    const applied = [];
    const rejected = [];
    const appliedSet = new Set(site.appliedOpIds || []);

    for (const op of ops || []) {
        if (!op || !op.type) continue;
        if (op.operation_id && appliedSet.has(op.operation_id)) continue;

        if (op.type === 'MOVE_PARTY') {
            if (!site.areas[op.areaId]) {
                rejected.push(`MOVE_PARTY: unknown area ${op.areaId}`);
                continue;
            }
            site.activeAreaId = op.areaId;
            site.areas[op.areaId].playerKnowledge = 'VISITED';
            for (const c of site.areas[op.areaId].connections || []) {
                if (site.areas[c.to]?.playerKnowledge === 'UNREVEALED') {
                    site.areas[c.to].playerKnowledge = 'DISCOVERED';
                }
            }
            applied.push(`Party -> ${site.areas[op.areaId].name}`);
        } else if (op.type === 'SET_ASSET') {
            const asset = site.assets[op.assetId];
            if (!asset) {
                rejected.push(`SET_ASSET: unknown asset ${op.assetId}`);
                continue;
            }
            // Causality Lock: prevent reviving DEAD/DESTROYED assets unless isUser
            if (!isUser && (asset.status === 'DEAD' || asset.status === 'DESTROYED') && op.status === 'ACTIVE') {
                rejected.push(`Causality Lock: refused reviving ${asset.name} (${asset.status})`);
                continue;
            }
            if (op.status) {
                if ((op.status === 'DEAD' || op.status === 'DESTROYED') && !isUser && !op.cause) {
                    rejected.push(`Causality Lock: marking ${asset.name} ${op.status} requires cause`);
                    continue;
                }
                asset.status = op.status;
                if (op.cause) asset.cause = String(op.cause);
                if (op.actor) asset.actor = String(op.actor);
            }
            if (op.playerKnowledge && ['UNREVEALED', 'SUSPECTED', 'KNOWN'].includes(op.playerKnowledge)) {
                asset.playerKnowledge = op.playerKnowledge;
            }
            applied.push(`Updated ${asset.name}`);
        } else if (op.type === 'MOVE_ASSET') {
            const asset = site.assets[op.assetId];
            if (!asset || !site.areas[op.toAreaId]) {
                rejected.push(`MOVE_ASSET: invalid asset or area`);
                continue;
            }
            asset.areaId = op.toAreaId;
            applied.push(`Moved ${asset.name} -> ${op.toAreaId}`);
        } else if (op.type === 'ADD_ASSET') {
            if (!site.areas[op.areaId]) {
                rejected.push(`ADD_ASSET: unknown area ${op.areaId}`);
                continue;
            }
            const id = String(op.id || `asset_${Object.keys(site.assets).length + 1}`);
            site.assets[id] = {
                id,
                areaId: op.areaId,
                type: ASSET_TYPES.includes(op.assetType) ? op.assetType : 'OBJECT',
                name: String(op.name || 'Object'),
                count: Math.max(1, Number(op.count) || 1),
                status: 'ACTIVE',
                cause: '',
                actor: '',
                playerKnowledge: op.playerKnowledge || 'KNOWN',
            };
            applied.push(`+${site.assets[id].name}`);
        }

        if (op.operation_id) {
            appliedSet.add(op.operation_id);
        }
    }

    site.appliedOpIds = [...appliedSet].slice(-200);
    return { site, applied, rejected };
}

export function shouldEvolveSite(site, currentWorldTime, intervalHours = 12) {
    if (!site || !currentWorldTime) return { due: false, elapsedHours: 0 };
    if (!site.lastEvolutionTime) return { due: false, elapsedHours: 0, needsAnchor: true };
    const elapsed = diffTimeHours(site.lastEvolutionTime, currentWorldTime);
    if (elapsed === null || elapsed < Math.max(1, Number(intervalHours) || 12)) {
        return { due: false, elapsedHours: elapsed || 0 };
    }
    return { due: true, elapsedHours: Math.round(elapsed) };
}

/**
 * Anti-Hallucination [DUNGEON_REALITY] Projection.
 */
export function projectDungeonReality(site) {
    if (!site || !Object.keys(site.areas || {}).length) return null;
    const activeArea = site.areas[site.activeAreaId];
    const areaLines = Object.values(site.areas).map(a => {
        const assets = Object.values(site.assets || {})
            .filter(x => x.areaId === a.id && x.status === 'ACTIVE')
            .map(x => `${x.name} [${x.type}, ${x.playerKnowledge}]`);
        const conns = (a.connections || []).map(c => `${c.to}${c.locked ? '(locked)' : ''}`).join(', ');
        return `- [${a.id}] ${a.name} (${a.playerKnowledge})${a.id === site.activeAreaId ? ' ★PARTY' : ''} -> ${conns}${assets.length ? ` | Assets: ${assets.join('; ')}` : ''}`;
    });

    const fullText = [
        `<Dungeon_Reality site="${site.name}" current="${activeArea?.name || ''}">`,
        'Objective Map Canon: Do NOT invent enemies, traps, or loot not listed here even on successful Perception checks. Respect playerKnowledge (do not spoil UNREVEALED areas prematurely).',
        ...areaLines,
        '</Dungeon_Reality>',
    ].join('\n');

    return {
        fullText,
        compactText: `<Dungeon_Reality site="${site.name}" current="${activeArea?.name || ''}">Areas: ${Object.keys(site.areas).length}</Dungeon_Reality>`,
    };
}

/**
 * Hierarchical Map Hosting: attaches a child site inside a parent site's area.
 * Depth is strictly capped at MAX_MAP_DEPTH (3).
 */
export function attachSubSite(mapsState, { parentSiteId, parentAreaId, childSite } = {}) {
    const state = deepClone(mapsState || { activeSiteId: null, sites: {} });
    state.sites = state.sites || {};
    const parent = state.sites[parentSiteId];
    if (!parent) {
        return { ok: false, error: `Parent site "${parentSiteId}" not found`, state };
    }
    if (!parent.areas?.[parentAreaId]) {
        return { ok: false, error: `Parent area "${parentAreaId}" not found in "${parent.name}"`, state };
    }
    if (!childSite || !childSite.id) {
        return { ok: false, error: 'Child site must have a valid id', state };
    }

    const parentDepth = Number(parent.depth) || 0;
    const nextDepth = parentDepth + 1;
    if (nextDepth > MAX_MAP_DEPTH) {
        return { ok: false, error: `Maximum hierarchical map depth (${MAX_MAP_DEPTH}) exceeded`, state };
    }

    const child = deepClone(childSite);
    child.parentSiteId = String(parentSiteId);
    child.parentAreaId = String(parentAreaId);
    child.depth = nextDepth;
    state.sites[child.id] = child;
    parent.areas[parentAreaId].subSiteId = child.id;
    return { ok: true, error: null, state, childSite: child };
}

function normalizeToken(str) {
    return String(str || '').trim().toLowerCase().replace(/\s+/g, ' ');
}

function scoreMatch(candidate, query) {
    const c = normalizeToken(candidate);
    const q = normalizeToken(query);
    if (!c || !q) return 0;
    if (c === q) return 100;
    if (c.startsWith(q)) return 80;
    if (c.includes(q)) return 60;
    const qWords = q.split(' ').filter(Boolean);
    const hits = qWords.filter(w => c.includes(w)).length;
    return hits > 0 ? Math.round((hits / qWords.length) * 45) : 0;
}

export function buildSiteBreadcrumb(mapsState, siteId, areaId = null) {
    const sites = mapsState?.sites || {};
    const chain = [];
    const seen = new Set();
    let cur = sites[siteId];
    while (cur && !seen.has(cur.id)) {
        seen.add(cur.id);
        chain.unshift(cur.name || cur.id);
        cur = cur.parentSiteId ? sites[cur.parentSiteId] : null;
    }
    const targetSite = sites[siteId];
    if (areaId && targetSite?.areas?.[areaId]) {
        chain.push(targetSite.areas[areaId].name || areaId);
    }
    return chain.join(' :: ');
}

/**
 * Fuzzy breadcrumb location resolver.
 * Supports "Monastery :: Courtyard", "Monastery > Courtyard", or "Courtyard".
 */
export function resolveLocationPath(mapsState, query) {
    const sites = mapsState?.sites || {};
    const siteList = Object.values(sites);
    if (!siteList.length || !query || !String(query).trim()) return null;

    const parts = String(query)
        .split(/::|>|\//)
        .map(s => s.trim())
        .filter(Boolean);
    if (!parts.length) return null;

    let best = null;

    if (parts.length >= 2) {
        const siteQuery = parts[parts.length - 2];
        const areaQuery = parts[parts.length - 1];
        for (const site of siteList) {
            const sScore = Math.max(scoreMatch(site.name, siteQuery), scoreMatch(site.id, siteQuery));
            if (sScore === 0) continue;
            for (const area of Object.values(site.areas || {})) {
                const aScore = Math.max(scoreMatch(area.name, areaQuery), scoreMatch(area.id, areaQuery));
                if (aScore === 0) continue;
                const total = sScore + aScore;
                if (!best || total > best.score) {
                    best = {
                        score: total,
                        siteId: site.id,
                        areaId: area.id,
                        siteName: site.name,
                        areaName: area.name,
                        breadcrumb: buildSiteBreadcrumb(mapsState, site.id, area.id),
                    };
                }
            }
        }
    } else {
        const q = parts[0];
        // Prefer active site on ties
        for (const site of siteList) {
            const activeBonus = site.id === mapsState.activeSiteId ? 5 : 0;
            for (const area of Object.values(site.areas || {})) {
                const aScore = Math.max(scoreMatch(area.name, q), scoreMatch(area.id, q));
                if (aScore === 0) continue;
                const total = aScore + activeBonus;
                if (!best || total > best.score) {
                    best = {
                        score: total,
                        siteId: site.id,
                        areaId: area.id,
                        siteName: site.name,
                        areaName: area.name,
                        breadcrumb: buildSiteBreadcrumb(mapsState, site.id, area.id),
                    };
                }
            }
        }
    }

    if (!best) return null;
    const { score: _s, ...result } = best;
    return result;
}

/**
 * Formats a concise narrator digest of recent site activity & transactions.
 */
export function formatNarratorSiteActivity(site, transactions = []) {
    if (!site) return '';
    const activeArea = site.areas?.[site.activeAreaId];
    const loc = activeArea ? `${site.name} @ ${activeArea.name}` : site.name;
    const items = (transactions || []).map(tx => {
        if (!tx || typeof tx !== 'object') return String(tx || '');
        if (tx.type === 'MOVE_PARTY') {
            const target = site.areas?.[tx.areaId]?.name || tx.areaId;
            return `Party moved to ${target}`;
        }
        if (tx.type === 'SET_ASSET') {
            const asset = site.assets?.[tx.assetId]?.name || tx.assetId;
            const status = tx.status ? ` -> ${tx.status}` : '';
            const cause = tx.cause ? ` (${tx.cause})` : '';
            return `${asset}${status}${cause}`;
        }
        if (tx.type === 'MOVE_ASSET') {
            const asset = site.assets?.[tx.assetId]?.name || tx.assetId;
            const target = site.areas?.[tx.toAreaId]?.name || tx.toAreaId;
            return `${asset} relocated to ${target}`;
        }
        if (tx.type === 'ADD_ASSET') {
            const target = site.areas?.[tx.areaId]?.name || tx.areaId;
            return `Spotted ${tx.name || tx.assetType || 'object'} in ${target}`;
        }
        return tx.type || '';
    }).filter(Boolean);

    if (!items.length) return `[Site Activity: ${loc}] No spatial changes.`;
    return `[Site Activity: ${loc}] ${items.join('; ')}.`;
}

/**
 * Map CRUD Helpers
 */
export function addAreaToSite(prevSite, {
    id,
    name = 'New Chamber',
    kind = 'chamber',
    description = '',
    playerKnowledge = 'DISCOVERED',
    connectTo = [],
    door = '',
    locked = false,
} = {}) {
    if (!prevSite) return { ok: false, error: 'Site required', site: prevSite, areaId: null };
    const site = deepClone(prevSite);
    site.areas = site.areas || {};
    const areaId = String(id || `area_${Object.keys(site.areas).length + 1}_${Date.now().toString(36).slice(-3)}`);
    if (site.areas[areaId]) {
        return { ok: false, error: `Area "${areaId}" already exists`, site, areaId: null };
    }
    site.areas[areaId] = {
        id: areaId,
        name: String(name || areaId),
        kind: String(kind || 'chamber'),
        description: String(description || ''),
        playerKnowledge: ['UNREVEALED', 'DISCOVERED', 'VISITED'].includes(playerKnowledge) ? playerKnowledge : 'DISCOVERED',
        connections: [],
    };
    const targets = Array.isArray(connectTo) ? connectTo : (connectTo ? [connectTo] : []);
    for (const targetId of targets) {
        if (site.areas[targetId] && targetId !== areaId) {
            site.areas[areaId].connections.push({ to: targetId, door: String(door || ''), locked: Boolean(locked) });
            if (!site.areas[targetId].connections.some(c => c.to === areaId)) {
                site.areas[targetId].connections.push({ to: areaId, door: String(door || ''), locked: Boolean(locked) });
            }
        }
    }
    if (!site.activeAreaId) site.activeAreaId = areaId;
    return { ok: true, error: null, site, areaId };
}

export function updateAreaInSite(prevSite, areaId, patch = {}) {
    if (!prevSite?.areas?.[areaId]) {
        return { ok: false, error: `Area "${areaId}" not found`, site: prevSite };
    }
    const site = deepClone(prevSite);
    const area = site.areas[areaId];
    if (patch.name !== undefined) area.name = String(patch.name);
    if (patch.kind !== undefined) area.kind = String(patch.kind);
    if (patch.description !== undefined) area.description = String(patch.description);
    if (patch.playerKnowledge && ['UNREVEALED', 'DISCOVERED', 'VISITED'].includes(patch.playerKnowledge)) {
        area.playerKnowledge = patch.playerKnowledge;
    }
    return { ok: true, error: null, site };
}

export function deleteAreaFromSite(prevSite, areaId) {
    if (!prevSite?.areas?.[areaId]) {
        return { ok: false, error: `Area "${areaId}" not found`, site: prevSite };
    }
    const site = deepClone(prevSite);
    delete site.areas[areaId];
    for (const a of Object.values(site.areas)) {
        a.connections = (a.connections || []).filter(c => c.to !== areaId);
    }
    for (const [assetId, asset] of Object.entries(site.assets || {})) {
        if (asset.areaId === areaId) delete site.assets[assetId];
    }
    if (site.activeAreaId === areaId) {
        site.activeAreaId = Object.keys(site.areas)[0] || null;
    }
    return { ok: true, error: null, site };
}

export function connectAreasInSite(prevSite, fromId, toId, { door = '', locked = false, disconnect = false } = {}) {
    if (!prevSite?.areas?.[fromId] || !prevSite?.areas?.[toId] || fromId === toId) {
        return { ok: false, error: 'Invalid area IDs for connection', site: prevSite };
    }
    const site = deepClone(prevSite);
    const a = site.areas[fromId];
    const b = site.areas[toId];
    a.connections = (a.connections || []).filter(c => c.to !== toId);
    b.connections = (b.connections || []).filter(c => c.to !== fromId);
    if (!disconnect) {
        a.connections.push({ to: toId, door: String(door || ''), locked: Boolean(locked) });
        b.connections.push({ to: fromId, door: String(door || ''), locked: Boolean(locked) });
    }
    return { ok: true, error: null, site };
}

export function exportMapPackage(mapsState) {
    const pkg = {
        format: 'GameFramework.MapPackage',
        version: 1,
        exportedAt: new Date().toISOString(),
        activeSiteId: mapsState?.activeSiteId || null,
        sites: deepClone(mapsState?.sites || {}),
    };
    return JSON.stringify(pkg, null, 2);
}

export function importMapPackage(raw) {
    try {
        const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
        if (!parsed || typeof parsed !== 'object' || !parsed.sites || typeof parsed.sites !== 'object') {
            return { ok: false, error: 'Invalid map package: missing sites object', state: null };
        }
        const sites = deepClone(parsed.sites);
        const siteIds = Object.keys(sites);
        const activeSiteId = parsed.activeSiteId && sites[parsed.activeSiteId]
            ? parsed.activeSiteId
            : (siteIds[0] || null);
        return {
            ok: true,
            error: null,
            state: { activeSiteId, sites },
        };
    } catch (err) {
        return { ok: false, error: `JSON parse error: ${err?.message || err}`, state: null };
    }
}
