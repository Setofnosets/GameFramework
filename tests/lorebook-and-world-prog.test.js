import { describe, it, expect } from 'vitest';
import {
    indexLoreEntries,
    scanKeywordMatches,
    selectActiveLoreEntries,
    parseLorebookCommit,
} from '../src/modules/lorebook-protocol.js';
import {
    worldProgressionModule,
    shouldRunWorldProgression,
    parseWorldProgressionResponse,
} from '../src/modules/world-progression.js';

describe('Non-Destructive Lorebook Agent Protocol', () => {
    it('indexes external card lorebooks as read-only and enforces activation budget priority', () => {
        const ext = indexLoreEntries([
            { uid: 1, comment: 'Shadowfangs', key: ['shadowfang', 'wolves'], content: 'Shadow wolves of the deep woods.' },
            { uid: 2, comment: 'Moon Shrine', key: ['shrine'], content: 'Ancient shrine.' },
        ], 'Seraphina_Book', true);
        expect(ext[0].readOnly).toBe(true);

        const kw = scanKeywordMatches(ext, 'She warned about the Shadowfangs.');
        expect(kw).toEqual(['Seraphina_Book::1']);

        const active = selectActiveLoreEntries({
            allEntries: ext,
            pinnedIds: ['Seraphina_Book::2'],
            keywordIds: kw,
            maxActivations: 1,
        });
        expect(active.length).toBe(1);
        expect(active[0].id).toBe('Seraphina_Book::2'); // pinned beats keyword

        const commit = parseLorebookCommit('{"activate":["Seraphina_Book::1"],"chronicleNotes":[{"title":"Shadowfang Sighting","keys":["shadowfang"],"content":"Spotted near courtyard."}]}');
        expect(commit.ok).toBe(true);
        expect(commit.chronicleNotes.length).toBe(1);
    });
});

describe('Clock-Driven World Progression', () => {
    it('triggers only when elapsed hours exceed intervalHours and projects reports', () => {
        let st = worldProgressionModule.empty();
        expect(shouldRunWorldProgression(st, 'Day 1, 08:00 AM', 24).needsAnchor).toBe(true);

        st = worldProgressionModule.apply(st, { anchorTime: 'Day 1, 08:00 AM' }).state;
        expect(shouldRunWorldProgression(st, 'Day 1, 06:00 PM', 24).due).toBe(false);
        expect(shouldRunWorldProgression(st, 'Day 2, 10:00 AM', 24)).toMatchObject({ due: true, elapsedHours: 26 });

        const parsed = parseWorldProgressionResponse('{"summary":"The northern pass froze over.","impacts":["Trade delayed"]}');
        expect(parsed.ok).toBe(true);

        st = worldProgressionModule.apply(st, {
            addReport: { time: 'Day 2, 10:00 AM', elapsedHours: 26, summary: parsed.summary, impacts: parsed.impacts },
        }).state;
        expect(worldProgressionModule.projectForPrompt(st).fullText).toContain('northern pass froze over');
    });
});
