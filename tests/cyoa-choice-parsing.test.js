import { describe, it, expect } from 'vitest';
import { parseCyoaChoices, normalizeChoiceText, stripOldCyoaFromChat } from '../src/core/prompt/cyoa.js';

describe('CYOA choice parsing tolerates model format drift', () => {
    it('parses the canonical format', () => {
        const s = 'Story.\n<choices>\n<button>[NORMAL] Obey the reflection.</button>\n<button>[NARRATIVE] Pray.</button>\n</choices>';
        expect(parseCyoaChoices(s)).toEqual(['[NORMAL] Obey the reflection.', '[NARRATIVE] Pray.']);
    });

    it('accepts button attributes and entities', () => {
        const s = '<choices><button type="button">Touch the mirror&#39;s surface</button><button class="x">Run &amp; hide</button></choices>';
        expect(parseCyoaChoices(s)).toEqual(["Touch the mirror's surface", 'Run & hide']);
    });

    it('accepts an unclosed <choices> block (truncated reply)', () => {
        const s = 'Story.\n<choices>\n<button>A</button>\n<button>B</button>';
        expect(parseCyoaChoices(s)).toEqual(['A', 'B']);
    });

    it('accepts <choice> items instead of <button>', () => {
        expect(parseCyoaChoices('<choices><choice>A</choice><choice>B</choice></choices>')).toEqual(['A', 'B']);
    });

    it('accepts bare <button> runs with no <choices> wrapper, but not a lone button', () => {
        expect(parseCyoaChoices('Story.\n<button>A</button>\n<button>B</button>')).toEqual(['A', 'B']);
        expect(parseCyoaChoices('Story with one <button>prop</button>.')).toEqual([]);
    });

    it('falls back to numbered lines and strips code fences', () => {
        const s = '<choices>\n```\n1. [NORMAL] Go\n2) [NARRATIVE] Wait\n```\n</choices>';
        expect(parseCyoaChoices(s)).toEqual(['[NORMAL] Go', '[NARRATIVE] Wait']);
    });

    it('does not treat <choices> as a <choice> item', () => {
        expect(parseCyoaChoices('<choices>\n- Go\n- Stay\n</choices>')).toEqual(['Go', 'Stay']);
    });
});

describe('normalizeChoiceText matches raw choices to rendered DOM text', () => {
    it('ignores markdown, smart quotes, entities, numbering and whitespace', () => {
        const raw = "[NORMAL] *Touch* the mirror's   surface — now";
        const rendered = '1. [NORMAL] Touch the mirror’s surface — now';
        expect(normalizeChoiceText(rendered)).toBe(normalizeChoiceText(raw));
        expect(normalizeChoiceText('Run &amp; hide')).toBe(normalizeChoiceText('Run & hide'));
    });
});

describe('stripOldCyoaFromChat', () => {
    it('strips unclosed <choices> blocks from old messages', () => {
        const chat = [
            { is_user: false, mes: 'Old.\n<choices><button>A</button>' },
            { is_user: false, mes: 'New.\n<choices><button>B</button></choices>' },
        ];
        const out = stripOldCyoaFromChat(chat, 1);
        expect(out[0].mes).toBe('Old.');
        expect(out[1].mes).toContain('<choices>');
    });
});
