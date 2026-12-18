/**
 * Shared mastery-tick math used by Dynamic Class Mastery and skill improve-by-use growth:
 * named tick sizes, speed scaling, narrative caps, per-encounter use caps, recent-event logs and toasts.
 * Pure JS — zero DOM/SillyTavern dependencies.
 */

import { CLASS_MASTERY_TICK_AMOUNTS } from '../class-system/constants.js';

/** Named narrative tick sizes (shared by class mastery and skill growth). */
export const MASTERY_TICK_SIZES = {
    minor: CLASS_MASTERY_TICK_AMOUNTS.minor,
    moderate: CLASS_MASTERY_TICK_AMOUNTS.moderate,
    major: CLASS_MASTERY_TICK_AMOUNTS.major,
};

export const MASTERY_SPEED_MIN = 0.25;
export const MASTERY_SPEED_MAX = 4;

/** 'minor' | 'moderate' | 'major' | number -> raw tick amount (unknown words -> 0). */
export function resolveTickAmount(amount, sizes = MASTERY_TICK_SIZES) {
    if (typeof amount === 'string') {
        const l = amount.trim().toLowerCase();
        if (sizes && Object.prototype.hasOwnProperty.call(sizes, l)) return Number(sizes[l]) || 0;
    }
    const n = Number(amount);
    return Number.isFinite(n) ? Math.round(n) : 0;
}

export function clampMasterySpeed(speed) {
    return Math.max(MASTERY_SPEED_MIN, Math.min(MASTERY_SPEED_MAX, Number(speed) || 1));
}

/** Applies the speed dial: positive ticks never round down to 0. */
export function scaleTick(rawDelta, speed = 1) {
    const s = clampMasterySpeed(speed);
    return rawDelta > 0 ? Math.max(1, Math.round(rawDelta * s)) : rawDelta;
}

/** Caps one narrative tick at the largest named size (when `cap` is on). */
export function capNarrativeTick(rawDelta, cap = true, max = MASTERY_TICK_SIZES.major) {
    return cap && rawDelta > max ? max : rawDelta;
}

/** Uses x per-use tick, bounded by a per-encounter cap. */
export function encounterUseTicks(uses, perUse = CLASS_MASTERY_TICK_AMOUNTS.skillUse, cap = CLASS_MASTERY_TICK_AMOUNTS.skillUseEncounterCap) {
    const n = Math.max(0, Number(uses) || 0);
    return Math.min(Math.max(0, Number(cap) || 0), n * Math.max(0, Number(perUse) || 0));
}

/** Appends an event to a bounded recent-events list (mutates and returns the list). */
export function pushRecentEvent(list, event, max = 20) {
    const arr = Array.isArray(list) ? list : [];
    arr.push(event);
    if (arr.length > max) arr.splice(0, arr.length - max);
    return arr;
}

/** "Name Mastery +5 (30/100) — reason" style toast text. */
export function tickToastText(label, delta, value, max = 100, reason = '') {
    return `${label} +${delta} (${value}/${max})${reason ? ` — ${reason}` : ''}`;
}
