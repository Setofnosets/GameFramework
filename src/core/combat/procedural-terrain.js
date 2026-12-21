/**
 * Procedural Tactical Terrain Generator & Reachable/Targetable Cell Queries.
 * Pure JS — zero DOM/SillyTavern dependencies.
 */

import { createSeededRng } from '../dice/dice.js';
import {
    TERRAIN_MODIFIERS,
    chebyshevDistance,
    getTerrainAt,
    hasLineOfSight,
    inBounds,
} from './aoe.js';

export const TERRAIN_THEMES = ['dungeon', 'forest', 'cave', 'city', 'interior', 'plain'];

const THEME_PALETTES = {
    dungeon: ['wall', 'wall', 'cover', 'rubble', 'hazard', 'high_ground'],
    forest: ['cover', 'cover', 'rubble', 'high_ground', 'water', 'wall'],
    cave: ['wall', 'rubble', 'rubble', 'water', 'hazard', 'high_ground'],
    city: ['wall', 'cover', 'cover', 'high_ground', 'rubble'],
    interior: ['cover', 'cover', 'wall', 'rubble', 'hazard'],
    plain: ['cover', 'high_ground', 'rubble', 'water'],
};

function nextFloat(rng) {
    if (rng && typeof rng.nextFloat === 'function') return rng.nextFloat();
    if (typeof rng === 'function') return rng();
    return 0.5;
}

/**
 * Generates a deterministic procedural terrain grid keeping left/right spawn lanes open.
 */
export function generateProceduralTerrain({
    size = 10,
    theme = 'dungeon',
    density = 0.22,
    rng = null,
} = {}) {
    const dim = Math.min(20, Math.max(6, Number(size) || 10));
    const safeTheme = TERRAIN_THEMES.includes(theme) ? theme : 'dungeon';
    const palette = THEME_PALETTES[safeTheme] || THEME_PALETTES.dungeon;
    const clampedDensity = Math.max(0, Math.min(0.65, Number(density) || 0.22));
    const prng = rng || createSeededRng(`terrain_${safeTheme}_${dim}`);

    const cells = Array.from({ length: dim }, () => Array.from({ length: dim }, () => 'open'));

    for (let y = 0; y < dim; y++) {
        for (let x = 0; x < dim; x++) {
            // Keep left and right spawn lanes (columns 0..1 and dim-2..dim-1) open
            if (x <= 1 || x >= dim - 2) continue;
            if (nextFloat(prng) < clampedDensity) {
                const idx = Math.floor(nextFloat(prng) * palette.length) % palette.length;
                cells[y][x] = palette[idx];
            }
        }
    }

    return { width: dim, height: dim, cells };
}

/**
 * Returns all grid cells reachable by `unit` within `unit.move` movement budget.
 */
export function getReachableCells(board, unit) {
    if (!board?.grid || !unit || unit.defeated) return [];
    const { width, height } = board.grid;
    const maxMove = Math.max(0, Number(unit.budget?.move ?? unit.move ?? 5));
    const occupied = new Set(
        (board.units || [])
            .filter(u => !u.defeated && u.id !== unit.id)
            .map(u => `${u.x},${u.y}`)
    );

    const startKey = `${unit.x},${unit.y}`;
    const dist = new Map([[startKey, 0]]);
    const queue = [{ x: unit.x, y: unit.y, cost: 0 }];
    const reachable = [];

    while (queue.length) {
        queue.sort((a, b) => a.cost - b.cost);
        const cur = queue.shift();
        const ck = `${cur.x},${cur.y}`;
        if (cur.cost > (dist.get(ck) ?? Infinity)) continue;

        if (ck !== startKey && !occupied.has(ck)) {
            reachable.push({ x: cur.x, y: cur.y, cost: cur.cost });
        }

        for (let dy = -1; dy <= 1; dy++) {
            for (let dx = -1; dx <= 1; dx++) {
                if (dx === 0 && dy === 0) continue;
                const nx = cur.x + dx;
                const ny = cur.y + dy;
                if (!inBounds(nx, ny, width, height)) continue;
                const nk = `${nx},${ny}`;
                if (occupied.has(nk)) continue;
                const t = TERRAIN_MODIFIERS[getTerrainAt(board.grid, nx, ny)] || TERRAIN_MODIFIERS.open;
                if (!t.passable) continue;
                const nextCost = cur.cost + t.moveCost;
                if (nextCost > maxMove) continue;
                if (nextCost < (dist.get(nk) ?? Infinity)) {
                    dist.set(nk, nextCost);
                    queue.push({ x: nx, y: ny, cost: nextCost });
                }
            }
        }
    }

    return reachable;
}

/**
 * Returns all grid cells within `range` of `unit` that have Line of Sight.
 */
export function getTargetableCells(board, unit, range = null) {
    if (!board?.grid || !unit || unit.defeated) return [];
    const { width, height } = board.grid;
    const r = Math.max(1, Number(range ?? unit.range ?? 1));
    const cells = [];

    for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
            if (x === unit.x && y === unit.y) continue;
            if (chebyshevDistance(unit, { x, y }) > r) continue;
            if (!hasLineOfSight(board.grid, unit, { x, y })) continue;
            cells.push({ x, y });
        }
    }
    return cells;
}
