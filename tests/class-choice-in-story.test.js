import { describe, it, expect } from 'vitest';

import { classSystemModule } from '../src/modules/class-system-module.js';
import { createEmptyClassState, transitionClass, applyClassEvent, isPlaceholderClassName } from '../src/core/class-system/engine.js';
import { parseClassSystemAnnotations } from '../src/core/class-system/annotations.js';
import { buildClassSystemContext } from '../src/core/class-system/prompts.js';
import { buildClerkMessages } from '../src/modules/clerk-protocol.js';
import { buildCompanionMessages } from '../src/modules/companion-protocol.js';

/** A class state as the sheet seeding left it for a PC whose sheet said "N/A" (before this fix). */
function seededNa() {
    return transitionClass(createEmptyClassState(''), { targetName: 'N/A', kind: 'base' }).state;
}

describe('Choosing a class in the story (isekai start with class N/A)', () => {
    it('treats N/A, None and similar sheet values as "no class"', () => {
        for (const n of ['N/A', 'n/a', 'None', 'no class', 'TBD', '-', '—', 'Unknown']) expect(isPlaceholderClassName(n)).toBe(true);
        expect(isPlaceholderClassName('Apprentice')).toBe(false);
    });

    it('applies a Clerk class_change that names the class in className (not newClass)', () => {
        const res = applyClassEvent(createEmptyClassState(''), { type: 'class_change', className: 'Apprentice', reason: 'Chose it before the goddess' });
        expect(res.state.activeClassName).toBe('Apprentice');
        expect(res.state.activeClassId).toBe('apprentice');
        expect(res.state.history.apprentice.kind).toBe('base');
    });

    it('replaces an unused N/A class without keeping N/A as a past class', () => {
        const res = applyClassEvent(seededNa(), { type: 'class_change', newClass: 'Apprentice' });
        expect(res.state.activeClassName).toBe('Apprentice');
        expect(Object.keys(res.state.history)).toEqual(['apprentice']);
        expect(res.toasts[0].text).toBe('Class set: Apprentice');
    });

    it('ignores a class_change that names no real class instead of making an "Adventurer"', () => {
        const res = applyClassEvent(createEmptyClassState(''), { type: 'class_change', reason: 'vague' });
        expect(res.state.activeClassId).toBe('');
    });

    it('clears an old chat\'s seeded N/A so the class reads as none', () => {
        const prev = { ...classSystemModule.empty(), state: seededNa() };
        const { state } = classSystemModule.apply(prev, { events: [] }, {});
        expect(state.state.activeClassId).toBe('');
        expect(state.state.activeClassName).toBe('');
    });

    it('records the class through the module from a Clerk delta', () => {
        const prev = { ...classSystemModule.empty(), state: seededNa() };
        const { state } = classSystemModule.apply(prev, { events: [{ type: 'class_change', className: 'Apprentice' }] }, { source: 'clerk' });
        expect(state.state.activeClassName).toBe('Apprentice');
    });

    it('reads *(Class chosen: X)* and *(Class change: None → X)* narrator tags', () => {
        const evs = parseClassSystemAnnotations('She smiles. *(Class chosen: Apprentice)* Then *(Class change: None → Apprentice. Reason: goddess)*');
        expect(evs.map(e => [e.type, e.newClass])).toEqual([['class_change', 'Apprentice'], ['class_change', 'Apprentice']]);
        const res = applyClassEvent(createEmptyClassState(''), evs[1]);
        expect(res.state.activeClassName).toBe('Apprentice');
    });

    it('tells the narrator the player has no class yet', () => {
        const { dynamicText } = buildClassSystemContext({ classState: createEmptyClassState(''), config: { classSystem: { parseInlineAnnotations: true } } });
        expect(dynamicText).toContain('NO class yet');
        expect(dynamicText).toContain('Class change: None');
    });
});

describe('Clerk sees and can set the class', () => {
    it('class system on: shows the current class and asks for class_change with newClass', () => {
        const config = { modules: { classSystem: true, rpgSheet: true }, classSystem: {} };
        const state = { classSystem: { state: seededNa() }, rpgSheet: { pc: { name: 'Hero', className: 'N/A' } } };
        const [sys, user] = buildClerkMessages({ config, state, latestAssistantText: 'You are now an Apprentice.' });
        expect(sys.content).toContain('"newClass"');
        expect(sys.content).toContain('FIRST class');
        expect(sys.content).toContain('Current PC class: none (classless)');
        expect(sys.content).not.toMatch(/"className": "string",\n/);
        expect(user.content).toContain('"classSystem":{"pc":{"className":"none (classless)"');
    });

    it('class system off: lets the Clerk write rpgSheet.pc.className', () => {
        const config = { modules: { rpgSheet: true }, classSystem: {} };
        const state = { rpgSheet: { pc: { name: 'Hero', className: 'N/A' } } };
        const [sys] = buildClerkMessages({ config, state, latestAssistantText: 'You are now an Apprentice.' });
        expect(sys.content).toContain('"className": "string"');
        expect(sys.content).toContain('rpgSheet.pc.className');
        expect(sys.content).toContain('Current: none (classless)');
    });
});

describe('Adventure Companion context', () => {
    it('sees the player\'s class and the recent story even with a large world state', () => {
        const state = {
            world: { notes: 'x'.repeat(20000) },
            rpgSheet: { pc: { name: 'Hero', className: 'N/A', level: 1 } },
            classSystem: { state: transitionClass(createEmptyClassState(''), { targetName: 'Apprentice', kind: 'base' }).state },
        };
        const msgs = buildCompanionMessages({
            question: 'What class am I?',
            state,
            recentMessages: [
                { is_user: false, name: 'Goddess', mes: 'Choose your path, child.' },
                { is_user: true, name: 'Arturo', mes: 'I choose to be an Apprentice.' },
            ],
        });
        const snap = msgs.find(m => m.content.startsWith('LIVE STATE SNAPSHOT')).content;
        expect(snap).toContain('"className":"Apprentice"');
        expect(snap.length).toBeLessThan(8000);
        const story = msgs.find(m => m.content.startsWith('RECENT STORY')).content;
        expect(story).toContain('I choose to be an Apprentice.');
        expect(msgs.at(-1).content).toBe('What class am I?');
    });
});
