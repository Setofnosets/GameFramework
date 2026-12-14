import { describe, it, expect } from 'vitest';
import { resolveHudLayout } from '../src/core/scripting/hud-layout.js';
import { sanitizePortraitUrl } from '../src/core/scripting/script-schema.js';

describe('Declarative Custom Card HUD Layout & URL Sanitization', () => {
    it('resolves bindings, enforces conditional `when` visibility, and blocks XSS portrait URLs', () => {
        expect(sanitizePortraitUrl('https://example.com/img.png')).toBe('https://example.com/img.png');
        expect(sanitizePortraitUrl('data:image/png;base64,abc')).toBe('data:image/png;base64,abc');
        expect(sanitizePortraitUrl('javascript:alert(1)')).toBe('');
        expect(sanitizePortraitUrl('data:text/html,<script>alert(1)</script>')).toBe('');

        const layout = {
            title: 'Status',
            portraitUrl: 'javascript:alert(1)',
            tabs: [{
                id: 'main',
                label: 'Main',
                widgets: [
                    { type: 'meter', label: 'Affection', path: 'affection', max: 100 },
                    { type: 'badge', label: 'Secret', path: 'secret', when: { path: 'affection', op: '>=', value: 50 } },
                ],
            }],
        };

        const low = resolveHudLayout(layout, { affection: 20, secret: 'Hidden' });
        expect(low.portraitUrl).toBe('');
        expect(low.tabs[0].widgets.length).toBe(1);

        const high = resolveHudLayout(layout, { affection: 60, secret: 'Revealed' });
        expect(high.tabs[0].widgets.length).toBe(2);
        expect(high.tabs[0].widgets[1].value).toBe('Revealed');
    });

    it('marks repeats whose short items should share a row', () => {
        const button = { type: 'button', label: '{name}', command: '!use {name}' };
        const widgets = [{ type: 'repeat', path: 'items', inline: true, widgets: [button] }, { type: 'repeat', path: 'items', widgets: [button] }];
        const [inline, cards] = resolveHudLayout({ widgets }, { items: [{ name: 'Rope' }] }).tabs[0].widgets;
        expect(inline).toMatchObject({ inline: true, items: [{ widgets: [{ label: 'Rope', command: '!use Rope' }] }] });
        expect(cards.inline).toBe(false);
    });
});
