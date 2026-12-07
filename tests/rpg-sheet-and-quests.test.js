import { describe, it, expect } from 'vitest';
import { rpgSheetModule } from '../src/modules/rpg-sheet.js';

describe('RPG Sheet, Party Bench/Unbench, Level-Up & Quest Deadlines', () => {
    it('deterministically benches/unbenches party members and flags level-up on XP threshold', () => {
        let st = rpgSheetModule.empty();
        st = rpgSheetModule.apply(st, {
            partyAdd: [{ id: 'lyra', name: 'Lyra', className: 'Mage', hp: 18, maxHp: 18, ac: 11 }],
            awardXp: 120,
        }).state;

        expect(st.pc.pendingLevelUp).toBe(true);
        expect(st.party.lyra.hp).toBe(18);

        st = rpgSheetModule.apply(st, { benchKey: 'lyra', benchReason: 'Guarding camp' }).state;
        expect(st.party.lyra).toBeUndefined();
        expect(st.benchedParty.lyra.benchReason).toBe('Guarding camp');

        st = rpgSheetModule.apply(st, { unbenchKey: 'lyra' }).state;
        expect(st.party.lyra.hp).toBe(18);
        expect(st.benchedParty.lyra).toBeUndefined();
    });

    it('auto-expires overdue quests based on deterministic clock comparison', () => {
        let st = rpgSheetModule.empty();
        st = rpgSheetModule.apply(st, {
            questsAdd: [{ title: 'Deliver Herb', giver: 'Alchemist', deadline: 'Day 1, 06:00 PM' }],
        }).state;

        const checked = rpgSheetModule.checkQuestDeadlines(st, 'Day 1, 08:00 PM');
        expect(checked.expired).toEqual(['Deliver Herb']);
        expect(checked.state.quests[0].status).toBe('failed');
        expect(checked.state.quests[0].frustration).toBe(1);
    });
});
