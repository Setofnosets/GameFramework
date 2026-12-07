/**
 * Declarative Custom Card HUD Layout Resolver.
 * Evaluates data bindings, conditional visibility (`when`), and sanitizes portrait URLs.
 * Pure JS — zero DOM/SillyTavern dependencies.
 */

import { getPathValue, evaluateCondition } from './declarative-engine.js';
import { sanitizePortraitUrl } from './script-schema.js';

export function resolveHudLayout(layout, data = {}, ctx = {}) {
    if (!layout || typeof layout !== 'object') return null;

    const tabs = (Array.isArray(layout.tabs) ? layout.tabs : [{ id: 'main', label: 'Status', widgets: layout.widgets || [] }])
        .map(tab => {
            const widgets = (tab.widgets || [])
                .filter(w => !w.when || evaluateCondition(w.when, data, ctx))
                .map(w => {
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
                });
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
