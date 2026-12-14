/**
 * Declarative Custom Card HUD Layout Resolver.
 * Evaluates data bindings, conditional visibility (`when`), and sanitizes portrait URLs.
 * Pure JS — zero DOM/SillyTavern dependencies.
 */

import { getPathValue, evaluateCondition } from './declarative-engine.js';
import { sanitizePortraitUrl } from './script-schema.js';

/**
 * Fills `{path}` placeholders from one repeated item. Unknown placeholders (an input's `{value}`)
 * and `{{macros}}` are left alone.
 */
export function fillTemplate(text, item) {
    return String(text ?? '').replace(/(?<!\{)\{([\w.]+)\}(?!\})/g, (whole, path) => {
        const v = getPathValue(item, path);
        return v === undefined || v === null || typeof v === 'object' ? whole : String(v);
    });
}

/** Text fields of a widget that may refer to the repeated item. */
function fillWidget(w, item) {
    // A nested repeat fills its own templates from its own items.
    if (w.type === 'repeat') return w;
    const out = { ...w };
    for (const key of ['label', 'title', 'subtitle', 'command', 'placeholder']) {
        if (w[key]) out[key] = fillTemplate(w[key], item);
    }
    if (Array.isArray(w.buttons)) {
        out.buttons = w.buttons
            .filter(b => !b.when || evaluateCondition(b.when, item))
            .map(b => ({ ...b, label: fillTemplate(b.label, item), command: fillTemplate(b.command, item) }));
    }
    return out;
}

function resolveWidgets(widgets, data, ctx) {
    return (widgets || [])
        .filter(w => !w.when || evaluateCondition(w.when, data, ctx))
        .map(w => resolveWidget(w, data, ctx));
}

function resolveWidget(w, data, ctx) {
    if (w.type === 'repeat') return resolveRepeat(w, data, ctx);
    const value = w.path ? getPathValue(data, w.path) : w.value;
    const max = w.maxPath ? Number(getPathValue(data, w.maxPath)) : (w.max !== undefined ? Number(w.max) : 100);
    let color = w.color || '';
    if (Array.isArray(w.colorThresholds) && Number.isFinite(Number(value))) {
        const num = Number(value);
        for (const th of w.colorThresholds) {
            if (th.gte !== undefined && num >= th.gte) { color = th.color; break; }
            if (th.lte !== undefined && num <= th.lte) { color = th.color; break; }
        }
    }
    return {
        type: w.type || 'stat',
        label: String(w.label || ''),
        value,
        max: Number.isFinite(max) && max > 0 ? max : 100,
        color,
        command: w.command ? String(w.command) : '',
        direct: Boolean(w.direct),
        placeholder: w.placeholder ? String(w.placeholder) : '',
        buttonLabel: w.buttonLabel ? String(w.buttonLabel) : 'Apply',
        buttons: Array.isArray(w.buttons) ? w.buttons : [],
        tooltip: w.tooltip && typeof w.tooltip === 'object' ? w.tooltip : null,
        spoiler: Boolean(w.spoiler),
    };
}

function resolveRepeat(w, data, ctx) {
    const source = getPathValue(data, w.path);
    const items = (Array.isArray(source) ? source : Object.values(source && typeof source === 'object' ? source : {}))
        .filter(it => it && typeof it === 'object' && (!w.filter || evaluateCondition(w.filter, it, ctx)));
    return {
        type: 'repeat',
        label: String(w.label || ''),
        empty: String(w.empty || ''),
        inline: Boolean(w.inline),
        items: items.map(it => ({
            title: fillTemplate(w.title, it),
            subtitle: fillTemplate(w.subtitle, it),
            widgets: resolveWidgets((w.widgets || []).map(child => fillWidget(child, it)), it, ctx),
        })),
    };
}

export function resolveHudLayout(layout, data = {}, ctx = {}) {
    if (!layout || typeof layout !== 'object') return null;

    const tabs = (Array.isArray(layout.tabs) ? layout.tabs : [{ id: 'main', label: 'Status', widgets: layout.widgets || [] }])
        .map(tab => {
            const widgets = resolveWidgets(tab.widgets, data, ctx);
            return {
                id: String(tab.id || tab.label || 'tab'),
                label: String(tab.label || 'Tab'),
                widgets,
            };
        });

    return {
        title: String(layout.title || 'Card HUD'),
        portraitUrl: sanitizePortraitUrl(layout.portraitUrl || data?.portraitUrl || ''),
        tabs,
    };
}
