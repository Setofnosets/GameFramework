/**
 * Interactive SVG Node-Edge Spatial Map Viewer.
 * Zero external graph libraries — deterministic layered/grid SVG layout
 * with Zoom/Pan controls, hierarchical breadcrumbs, GM Reveal All,
 * distinct asset type SVG badges, and collapsible Map CRUD & Import/Export.
 */

import { exportMapPackage } from '../core/maps/dungeon-map.js';

function esc(s) {
    return String(s ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

const ASSET_BADGE_META = {
    CREATURE: { icon: '⚔', color: '#ef4444', label: 'Creature' },
    GROUP: { icon: '⚔', color: '#dc2626', label: 'Group' },
    TRAP: { icon: '⚠', color: '#f59e0b', label: 'Trap' },
    HAZARD: { icon: '☢', color: '#ea580c', label: 'Hazard' },
    ALARM: { icon: '🔔', color: '#eab308', label: 'Alarm' },
    LOOT: { icon: '💎', color: '#22c55e', label: 'Loot' },
    OBJECT: { icon: '◆', color: '#38bdf8', label: 'Object' },
    BARRIER: { icon: '▓', color: '#a855f7', label: 'Barrier' },
    BUILDING: { icon: '⌂', color: '#94a3b8', label: 'Building' },
};

function computeLayeredLayout(areas, activeAreaId) {
    const coords = new Map();
    if (!areas.length) return { coords, width: 320, height: 220 };

    const areaMap = new Map(areas.map(a => [a.id, a]));
    const rootId = (activeAreaId && areaMap.has(activeAreaId)) ? activeAreaId : areas[0].id;

    // BFS layering from root for clean hierarchical/dungeon topology
    const layers = new Map();
    const visited = new Set();
    const queue = [{ id: rootId, depth: 0 }];
    visited.add(rootId);

    while (queue.length) {
        const { id, depth } = queue.shift();
        if (!layers.has(depth)) layers.set(depth, []);
        layers.get(depth).push(id);
        const area = areaMap.get(id);
        for (const c of area?.connections || []) {
            if (areaMap.has(c.to) && !visited.has(c.to)) {
                visited.add(c.to);
                queue.push({ id: c.to, depth: depth + 1 });
            }
        }
    }

    // Any disconnected areas go in an extra layer
    const maxDepth = layers.size ? Math.max(...layers.keys()) : 0;
    for (const a of areas) {
        if (!visited.has(a.id)) {
            const d = maxDepth + 1;
            if (!layers.has(d)) layers.set(d, []);
            layers.get(d).push(a.id);
            visited.add(a.id);
        }
    }

    const colGap = 86;
    const rowGap = 68;
    const padX = 48;
    const padY = 44;

    const sortedDepths = [...layers.keys()].sort((a, b) => a - b);
    const maxCols = Math.max(1, ...sortedDepths.map(d => layers.get(d).length));
    const width = Math.max(300, maxCols * colGap + padX * 2);
    const height = Math.max(200, sortedDepths.length * rowGap + padY * 2);

    sortedDepths.forEach((depth, rowIdx) => {
        const rowIds = layers.get(depth);
        const rowSpan = (rowIds.length - 1) * colGap;
        const startX = (width - rowSpan) / 2;
        const y = padY + rowIdx * rowGap;
        rowIds.forEach((id, colIdx) => {
            coords.set(id, {
                x: Math.round(startX + colIdx * colGap),
                y: Math.round(y),
            });
        });
    });

    return { coords, width, height };
}

function buildBreadcrumbChain(mapsState, site) {
    if (!site) return [];
    const sites = mapsState?.sites || {};
    const chain = [];
    const seen = new Set();
    let cur = site;
    while (cur && !seen.has(cur.id)) {
        seen.add(cur.id);
        chain.unshift({ id: cur.id, name: cur.name || cur.id });
        cur = cur.parentSiteId ? sites[cur.parentSiteId] : null;
    }
    return chain;
}

export function renderSpatialMap({
    site,
    mapsState = null,
    onMoveToArea,
    onMoveParty,
    onRevealAsset,
    onEvolve,
    onNavigateSite,
    onCrudAction,
    onImportExport,
} = {}) {
    const moveHandler = onMoveToArea || onMoveParty;
    const wrap = document.createElement('div');
    wrap.className = 'gf-map-viewer';

    const areas = Object.values(site?.areas || {});
    if (!areas.length) {
        wrap.innerHTML = '<div class="gf-empty">No areas in site.</div>';
        return wrap;
    }

    const revealAll = Boolean(site.revealAll);
    const { coords, width: W, height: H } = computeLayeredLayout(areas, site.activeAreaId);

    const drawnEdges = new Set();
    const edgeSvg = [];
    for (const a of areas) {
        const p1 = coords.get(a.id);
        if (!p1) continue;
        for (const c of a.connections || []) {
            const p2 = coords.get(c.to);
            if (!p2) continue;
            const key = [a.id, c.to].sort().join('--');
            if (drawnEdges.has(key)) continue;
            drawnEdges.add(key);
            edgeSvg.push(
                `<line x1="${p1.x}" y1="${p1.y}" x2="${p2.x}" y2="${p2.y}" stroke="${c.locked ? '#fbbf24' : 'rgba(255,255,255,0.28)'}" stroke-width="2" ${c.locked ? 'stroke-dasharray="4 3"' : ''} />`
            );
        }
    }

    const assetsByArea = new Map();
    for (const as of Object.values(site.assets || {})) {
        if (as.status !== 'ACTIVE') continue;
        if (!revealAll && as.playerKnowledge === 'UNREVEALED') continue;
        if (!assetsByArea.has(as.areaId)) assetsByArea.set(as.areaId, []);
        assetsByArea.get(as.areaId).push(as);
    }

    const nodeSvg = areas.map(a => {
        const p = coords.get(a.id);
        const isHere = a.id === site.activeAreaId;
        const hidden = !revealAll && a.playerKnowledge === 'UNREVEALED';
        const fill = isHere ? 'var(--gf-accent)'
            : a.playerKnowledge === 'VISITED' ? '#2c3e5a'
            : a.playerKnowledge === 'DISCOVERED' ? '#242938'
            : '#141722';
        const stroke = isHere ? '#ffffff' : hidden ? '#555d75' : 'var(--gf-accent)';

        const areaAssets = assetsByArea.get(a.id) || [];
        const badges = areaAssets.slice(0, 3).map((as, idx) => {
            const meta = ASSET_BADGE_META[as.type] || ASSET_BADGE_META.OBJECT;
            const bx = p.x - 14 + idx * 14;
            const by = p.y + 22;
            return `<g class="gf-asset-badge" data-asset-type="${esc(as.type)}"><circle cx="${bx}" cy="${by}" r="6.5" fill="${meta.color}" stroke="#0f172a" stroke-width="1" /><text x="${bx}" y="${by + 3}" text-anchor="middle" fill="#fff" font-size="7.5">${meta.icon}</text></g>`;
        }).join('');

        const subBadge = a.subSiteId
            ? `<text x="${p.x + 18}" y="${p.y - 12}" text-anchor="middle" fill="#38bdf8" font-size="9" title="Sub-map">⬡</text>`
            : '';

        return `
            <g class="gf-map-node" data-area-id="${esc(a.id)}" style="cursor:pointer;">
                <circle cx="${p.x}" cy="${p.y}" r="18" fill="${fill}" stroke="${stroke}" stroke-width="2" ${hidden ? 'stroke-dasharray="3 2"' : ''} />
                <text x="${p.x}" y="${p.y + 4}" text-anchor="middle" fill="#fff" font-size="9" font-weight="600">${esc(hidden ? '???' : a.name.slice(0, 8))}</text>
                ${isHere ? `<text x="${p.x}" y="${p.y - 22}" text-anchor="middle" fill="#fbbf24" font-size="8.5">★ HERE</text>` : ''}
                ${subBadge}
                ${badges}
            </g>
        `;
    }).join('');

    const breadcrumbs = buildBreadcrumbChain(mapsState, site);
    const breadcrumbHtml = breadcrumbs.length > 1
        ? `<div class="gf-map-breadcrumbs" style="display:flex;gap:4px;align-items:center;flex-wrap:wrap;margin-bottom:6px;font-size:11px;">
            ${breadcrumbs.map((b, i) => i < breadcrumbs.length - 1
                ? `<button type="button" class="gf-btn-xs gf-nav-site" data-site-id="${esc(b.id)}">${esc(b.name)}</button><span>::</span>`
                : `<strong>${esc(b.name)}</strong>`
            ).join('')}
           </div>`
        : '';

    const activeArea = site.areas[site.activeAreaId] || areas[0];
    const activeAreaAssets = Object.values(site.assets || {}).filter(x => x.areaId === activeArea.id);
    const areaOptions = areas.map(a => `<option value="${esc(a.id)}">${esc(a.name)}</option>`).join('');

    wrap.innerHTML = `
        <div class="gf-card">
            ${breadcrumbHtml}
            <div class="gf-card-title" style="display:flex;justify-content:space-between;align-items:center;gap:6px;flex-wrap:wrap;">
                <span>${esc(site.name)} <span class="gf-badge">${esc(site.scale)}</span></span>
                <span style="display:flex;gap:4px;align-items:center;">
                    <button type="button" class="gf-btn-xs gf-zoom-in" title="Zoom In">+</button>
                    <button type="button" class="gf-btn-xs gf-zoom-out" title="Zoom Out">-</button>
                    <button type="button" class="gf-btn-xs gf-zoom-reset" title="Reset View">Reset</button>
                    <button type="button" class="gf-btn-xs gf-toggle-reveal" title="GM Reveal All">${revealAll ? '👁 GM: ON' : '👁 GM: OFF'}</button>
                    ${onEvolve ? '<button type="button" class="gf-btn-xs gf-evolve-btn">Evolve</button>' : ''}
                </span>
            </div>
            <div class="gf-map-viewport" style="overflow:hidden;border-radius:6px;background:rgba(0,0,0,0.22);cursor:grab;">
                <svg class="gf-map-svg" viewBox="0 0 ${W} ${H}" width="100%" height="${Math.min(260, H)}">
                    <g class="gf-map-transform" transform="translate(0,0) scale(1)">
                        ${edgeSvg.join('')}
                        ${nodeSvg}
                    </g>
                </svg>
            </div>
            <div class="gf-muted-sm" style="margin-top:4px;">Click a node to move party. Drag canvas to pan.</div>
        </div>

        <div class="gf-card">
            <div class="gf-card-title">
                ${esc(activeArea.name)} <span class="gf-badge">${esc(activeArea.playerKnowledge)}</span>
                ${activeArea.subSiteId ? `<button type="button" class="gf-btn-xs gf-enter-subsite" data-site-id="${esc(activeArea.subSiteId)}">Enter Sub-Map ⬡</button>` : ''}
            </div>
            ${activeAreaAssets.length ? activeAreaAssets.map(as => {
                const meta = ASSET_BADGE_META[as.type] || ASSET_BADGE_META.OBJECT;
                return `
                <div class="gf-kv">
                    <span><span style="color:${meta.color};">${meta.icon}</span> ${esc(as.name)} [${esc(as.type)}] · ${esc(as.playerKnowledge)}</span>
                    ${as.playerKnowledge !== 'KNOWN' ? `<button type="button" class="gf-btn-xs gf-reveal-asset" data-asset-id="${esc(as.id)}">Reveal</button>` : '<span class="gf-badge">Known</span>'}
                </div>`;
            }).join('') : '<div class="gf-muted-sm">No assets in this area.</div>'}
        </div>

        <details class="gf-card gf-map-crud">
            <summary class="gf-card-title" style="cursor:pointer;">Map CRUD Editor &amp; Import/Export</summary>
            <div style="display:flex;flex-direction:column;gap:8px;margin-top:8px;">
                <div style="display:flex;gap:4px;">
                    <input type="text" class="gf-input gf-crud-room-name" placeholder="New room name..." style="flex:1;" />
                    <button type="button" class="gf-btn-xs gf-crud-add-room">+ Room</button>
                </div>
                <div style="display:flex;gap:4px;align-items:center;">
                    <select class="gf-input gf-crud-conn-from" style="flex:1;">${areaOptions}</select>
                    <span>↔</span>
                    <select class="gf-input gf-crud-conn-to" style="flex:1;">${areaOptions}</select>
                    <button type="button" class="gf-btn-xs gf-crud-connect">Connect</button>
                </div>
                <div style="display:flex;gap:4px;align-items:center;">
                    <select class="gf-input gf-crud-asset-type">
                        <option value="CREATURE">CREATURE</option>
                        <option value="TRAP">TRAP</option>
                        <option value="LOOT">LOOT</option>
                        <option value="OBJECT">OBJECT</option>
                        <option value="BARRIER">BARRIER</option>
                    </select>
                    <input type="text" class="gf-input gf-crud-asset-name" placeholder="Asset name..." style="flex:1;" />
                    <button type="button" class="gf-btn-xs gf-crud-add-asset">+ Asset</button>
                </div>
                <div style="display:flex;gap:6px;flex-wrap:wrap;">
                    <button type="button" class="gf-btn-xs gf-crud-delete-room">Delete Current Room</button>
                    <button type="button" class="gf-btn-xs gf-crud-export">Export JSON</button>
                    <button type="button" class="gf-btn-xs gf-crud-import">Import JSON</button>
                </div>
                <textarea class="gf-input gf-crud-json" rows="3" placeholder="Map Package JSON (export appears here or paste to import)..."></textarea>
            </div>
        </details>
    `;

    // Zoom & Pan state
    let scale = 1;
    let panX = 0;
    let panY = 0;
    let dragging = false;
    let lastX = 0;
    let lastY = 0;
    const transformGroup = wrap.querySelector('.gf-map-transform');
    const viewport = wrap.querySelector('.gf-map-viewport');

    function applyTransform() {
        if (transformGroup) {
            transformGroup.setAttribute('transform', `translate(${panX},${panY}) scale(${scale})`);
        }
    }

    wrap.querySelector('.gf-zoom-in')?.addEventListener('click', () => {
        scale = Math.min(2.5, +(scale + 0.2).toFixed(2));
        applyTransform();
    });
    wrap.querySelector('.gf-zoom-out')?.addEventListener('click', () => {
        scale = Math.max(0.5, +(scale - 0.2).toFixed(2));
        applyTransform();
    });
    wrap.querySelector('.gf-zoom-reset')?.addEventListener('click', () => {
        scale = 1;
        panX = 0;
        panY = 0;
        applyTransform();
    });

    if (viewport) {
        viewport.addEventListener('pointerdown', e => {
            if (e.target.closest('.gf-map-node')) return;
            dragging = true;
            lastX = e.clientX;
            lastY = e.clientY;
            viewport.style.cursor = 'grabbing';
        });
        viewport.addEventListener('pointermove', e => {
            if (!dragging) return;
            panX += e.clientX - lastX;
            panY += e.clientY - lastY;
            lastX = e.clientX;
            lastY = e.clientY;
            applyTransform();
        });
        const stopDrag = () => {
            dragging = false;
            viewport.style.cursor = 'grab';
        };
        viewport.addEventListener('pointerup', stopDrag);
        viewport.addEventListener('pointerleave', stopDrag);
    }

    // Node & Asset events
    wrap.querySelectorAll('.gf-map-node').forEach(g => {
        g.addEventListener('click', () => moveHandler?.(g.dataset.areaId));
    });
    wrap.querySelectorAll('.gf-reveal-asset').forEach(b => {
        b.addEventListener('click', () => onRevealAsset?.(b.dataset.assetId));
    });
    wrap.querySelectorAll('.gf-nav-site, .gf-enter-subsite').forEach(b => {
        b.addEventListener('click', () => onNavigateSite?.(b.dataset.siteId));
    });
    wrap.querySelector('.gf-evolve-btn')?.addEventListener('click', () => onEvolve?.());
    wrap.querySelector('.gf-toggle-reveal')?.addEventListener('click', () => {
        onCrudAction?.({ type: 'toggleRevealAll', value: !revealAll });
    });

    // CRUD events
    wrap.querySelector('.gf-crud-add-room')?.addEventListener('click', () => {
        const name = wrap.querySelector('.gf-crud-room-name')?.value?.trim();
        if (!name) return;
        onCrudAction?.({ type: 'addArea', name, connectTo: [activeArea.id] });
    });
    wrap.querySelector('.gf-crud-connect')?.addEventListener('click', () => {
        const fromId = wrap.querySelector('.gf-crud-conn-from')?.value;
        const toId = wrap.querySelector('.gf-crud-conn-to')?.value;
        if (fromId && toId && fromId !== toId) {
            onCrudAction?.({ type: 'connectAreas', fromId, toId });
        }
    });
    wrap.querySelector('.gf-crud-add-asset')?.addEventListener('click', () => {
        const assetType = wrap.querySelector('.gf-crud-asset-type')?.value || 'OBJECT';
        const name = wrap.querySelector('.gf-crud-asset-name')?.value?.trim();
        if (!name) return;
        onCrudAction?.({ type: 'addAsset', areaId: activeArea.id, assetType, name });
    });
    wrap.querySelector('.gf-crud-delete-room')?.addEventListener('click', () => {
        if (areas.length <= 1) return;
        onCrudAction?.({ type: 'deleteArea', areaId: activeArea.id });
    });
    wrap.querySelector('.gf-crud-export')?.addEventListener('click', () => {
        const json = exportMapPackage(mapsState || { activeSiteId: site.id, sites: { [site.id]: site } });
        const ta = wrap.querySelector('.gf-crud-json');
        if (ta) ta.value = json;
        onImportExport?.({ type: 'export', json });
    });
    wrap.querySelector('.gf-crud-import')?.addEventListener('click', () => {
        const json = wrap.querySelector('.gf-crud-json')?.value?.trim();
        if (!json) return;
        onImportExport?.({ type: 'import', json });
    });

    return wrap;
}
