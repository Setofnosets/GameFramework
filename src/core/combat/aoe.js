/**
 * Pure Grid Geometry, Line-of-Sight (Bresenham), 8-way Pathfinding,
 * and Burst / Cone / Line Area-of-Effect template calculations.
 * Pure JS — zero DOM/SillyTavern dependencies.
 */

export const TERRAIN_MODIFIERS = {
    open: { moveCost: 1, acBonus: 0, atkBonus: 0, blocksLos: false, passable: true },
    cover: { moveCost: 1, acBonus: 2, atkBonus: 0, blocksLos: false, passable: true },
    high_ground: { moveCost: 2, acBonus: 0, atkBonus: 1, blocksLos: false, passable: true },
    rubble: { moveCost: 2, acBonus: 0, atkBonus: 0, blocksLos: false, passable: true },
    water: { moveCost: 99, acBonus: 0, atkBonus: 0, blocksLos: false, passable: false },
    wall: { moveCost: 99, acBonus: 0, atkBonus: 0, blocksLos: true, passable: false },
    hazard: { moveCost: 1, acBonus: 0, atkBonus: 0, blocksLos: false, passable: true, hazardDice: '1d4' },
    objective: { moveCost: 1, acBonus: 0, atkBonus: 0, blocksLos: false, passable: true },
};

export function chebyshevDistance(a, b) {
    return Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));
}

export function inBounds(x, y, width, height) {
    return x >= 0 && y >= 0 && x < width && y < height;
}

export function getTerrainAt(grid, x, y) {
    if (!grid || !inBounds(x, y, grid.width, grid.height)) return 'wall';
    return grid.cells?.[y]?.[x] || 'open';
}

export function bresenhamLine(from, to) {
    const cells = [];
    let x0 = Math.round(from.x);
    let y0 = Math.round(from.y);
    const x1 = Math.round(to.x);
    const y1 = Math.round(to.y);
    const dx = Math.abs(x1 - x0);
    const dy = Math.abs(y1 - y0);
    const sx = x0 < x1 ? 1 : -1;
    const sy = y0 < y1 ? 1 : -1;
    let err = dx - dy;

    while (true) {
        cells.push({ x: x0, y: y0 });
        if (x0 === x1 && y0 === y1) break;
        const e2 = 2 * err;
        if (e2 > -dy) { err -= dy; x0 += sx; }
        if (e2 < dx) { err += dx; y0 += sy; }
    }
    return cells;
}

export function hasLineOfSight(grid, from, to) {
    if (!grid) return true;
    const line = bresenhamLine(from, to);
    for (let i = 1; i < line.length - 1; i++) {
        const t = getTerrainAt(grid, line[i].x, line[i].y);
        if (TERRAIN_MODIFIERS[t]?.blocksLos) return false;
    }
    return true;
}

/**
 * Computes affected grid cells for Burst/Aura, Cone (90° directional), or Line (Bresenham beam).
 */
export function getAoeCells({
    shape = 'burst',
    origin,
    target,
    radius = 1,
    length = 3,
    width = 1,
    grid,
    requireLos = true,
}) {
    const w = grid?.width || 12;
    const h = grid?.height || 12;
    const out = [];
    const seen = new Set();
    const pushIfValid = (x, y, losFrom) => {
        if (!inBounds(x, y, w, h)) return;
        const key = `${x},${y}`;
        if (seen.has(key)) return;
        if (requireLos && grid && !hasLineOfSight(grid, losFrom, { x, y })) return;
        seen.add(key);
        out.push({ x, y });
    };

    if (shape === 'burst' || shape === 'aura') {
        const center = shape === 'aura' ? origin : (target || origin);
        const r = Math.max(0, Number(radius) || 1);
        for (let y = center.y - r; y <= center.y + r; y++) {
            for (let x = center.x - r; x <= center.x + r; x++) {
                if (chebyshevDistance(center, { x, y }) <= r) {
                    pushIfValid(x, y, center);
                }
            }
        }
        return out;
    }

    if (shape === 'cone') {
        const len = Math.max(1, Number(length) || 3);
        const dx = (target?.x ?? origin.x + 1) - origin.x;
        const dy = (target?.y ?? origin.y) - origin.y;
        const dirAngle = Math.atan2(dy || 0, dx || (dy === 0 ? 1 : 0));
        const halfSpread = Math.PI / 4 + 0.05; // 90-degree cone

        for (let y = origin.y - len; y <= origin.y + len; y++) {
            for (let x = origin.x - len; x <= origin.x + len; x++) {
                if (x === origin.x && y === origin.y) continue;
                const dist = chebyshevDistance(origin, { x, y });
                if (dist > len) continue;
                const ang = Math.atan2(y - origin.y, x - origin.x);
                let diff = Math.abs(ang - dirAngle);
                if (diff > Math.PI) diff = 2 * Math.PI - diff;
                if (diff <= halfSpread) {
                    pushIfValid(x, y, origin);
                }
            }
        }
        return out;
    }

    if (shape === 'line') {
        const len = Math.max(1, Number(length) || 4);
        const dx = (target?.x ?? origin.x + 1) - origin.x;
        const dy = (target?.y ?? origin.y) - origin.y;
        const mag = Math.hypot(dx, dy) || 1;
        const end = {
            x: Math.round(origin.x + (dx / mag) * len),
            y: Math.round(origin.y + (dy / mag) * len),
        };
        const ray = bresenhamLine(origin, end);
        const pad = Math.max(0, Math.floor((Number(width) || 1) / 2));
        for (let i = 1; i < ray.length; i++) {
            const c = ray[i];
            if (chebyshevDistance(origin, c) > len) break;
            for (let oy = -pad; oy <= pad; oy++) {
                for (let ox = -pad; ox <= pad; ox++) {
                    pushIfValid(c.x + ox, c.y + oy, origin);
                }
            }
        }
        return out;
    }

    return out;
}

/**
 * 8-way Dijkstra pathfinding respecting terrain move costs and impassable cells.
 */
export function findPath(grid, start, goal, maxMove = 6, blockedKeys = new Set()) {
    if (!grid || !inBounds(goal.x, goal.y, grid.width, grid.height)) return null;
    const gKey = `${goal.x},${goal.y}`;
    const sKey = `${start.x},${start.y}`;
    if (sKey === gKey) return { path: [start], cost: 0 };

    const dist = new Map([[sKey, 0]]);
    const prev = new Map();
    const queue = [{ x: start.x, y: start.y, cost: 0 }];

    while (queue.length) {
        queue.sort((a, b) => a.cost - b.cost);
        const cur = queue.shift();
        const ck = `${cur.x},${cur.y}`;
        if (ck === gKey) {
            const path = [];
            let p = gKey;
            while (p) {
                const [px, py] = p.split(',').map(Number);
                path.unshift({ x: px, y: py });
                p = prev.get(p);
            }
            return { path, cost: cur.cost };
        }

        for (let dy = -1; dy <= 1; dy++) {
            for (let dx = -1; dx <= 1; dx++) {
                if (dx === 0 && dy === 0) continue;
                const nx = cur.x + dx;
                const ny = cur.y + dy;
                if (!inBounds(nx, ny, grid.width, grid.height)) continue;
                const nk = `${nx},${ny}`;
                if (blockedKeys.has(nk) && nk !== gKey) continue;
                const t = TERRAIN_MODIFIERS[getTerrainAt(grid, nx, ny)] || TERRAIN_MODIFIERS.open;
                if (!t.passable) continue;
                const nextCost = cur.cost + t.moveCost;
                if (nextCost > maxMove) continue;
                if (nextCost < (dist.get(nk) ?? Infinity)) {
                    dist.set(nk, nextCost);
                    prev.set(nk, ck);
                    queue.push({ x: nx, y: ny, cost: nextCost });
                }
            }
        }
    }
    return null;
}
