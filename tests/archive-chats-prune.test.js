import {
    openingTagOf, partStartsOf, planPruning, pruneChat, readsAsMeta, reviewMessagesOf, sharedWordShare, storyAfterOocNote,
} from '../tools/archive-chats/prune-core.mjs';

const ai = (mes, extra = {}) => ({ name: 'Assistant', is_user: false, mes, ...extra });
const user = (mes, extra = {}) => ({ name: 'Alex', is_user: true, mes, ...extra });
const texts = messages => messages.map(message => message.mes);
const keptTexts = messages => texts(pruneChat(messages).parts.flat());

describe('openingTagOf', () => {
    it('reads OOC tags, bracketed tags and commands', () => {
        expect(openingTagOf(user('[OOC: SESSION_RESUME] Load canonical state'))).toBe('SESSION_RESUME');
        expect(openingTagOf(user('[OOC: Class Schedule] For reference'))).toBe('CLASS');
        expect(openingTagOf(user('[OOC QUERY] why?'))).toBe('QUERY');
        expect(openingTagOf(ai('[SESSION WRITEBACK] **PC Canon Entry**'))).toBe('SESSION_WRITEBACK');
        expect(openingTagOf(user('!updatesheet Alex Hiro'))).toBe('!updatesheet');
        expect(openingTagOf(ai('[In-story time: 6:00 AM, Friday, December 10, 1999] The radiator'))).toBeNull();
        expect(openingTagOf(user('I head to class.'))).toBeNull();
    });
});

describe('readsAsMeta', () => {
    it.each([
        '[SESSION_WRITEBACK] SUMMARY: - Passed',
        '[OOC: Timeline Correction] You\'re right.',
        '# 🎯 QUICKSHEET CHARACTER ANALYSIS',
        '**CREATIVE_PROBLEM_SOLVING_PROXY** **1) SITUATION',
        '**[NPC_CARD]** ```',
        '**QUERY MODE — Derek Sandhorn Academic Connection (LATENT)**',
        '**Goal:** Debug and patch the memory leak',
        '**Correction and Clarification:** You are absolutely correct.',
        '*(Pausing story. Generating full psychological profile)*',
        'Canonical state loaded successfully.',
        '**Session state loaded successfully.**',
        'SUMMARY: - CS 299 compiler complete',
        'I need to stop and acknowledge the violation clearly.',
    ])('reads %s as meta', (text) => {
        expect(readsAsMeta(text)).toBe(true);
    });

    it.each([
        'The waitress scribbles on her pad, not looking up.',
        '[In-story time: 6:00 AM, Friday, December 10, 1999] The radiator hisses.',
        '"Perfect!" Vance grins. **Bang.** The door slams.',
    ])('reads %s as story', (text) => {
        expect(readsAsMeta(text)).toBe(false);
    });
});

describe('planPruning', () => {
    it('removes tool calls, a session resume and its acknowledgement, keeping the story after it', () => {
        const messages = [
            user('[OOC: SESSION_RESUME] Load canonical state exactly as written below.'),
            ai('Canonical state loaded successfully.', { is_system: true }),
            user('I set the alarm for 6 am and go to sleep.'),
            ai('<details><summary>Tool calls: TunnelVision Search</summary></details>', { is_system: true }),
            ai('The alarm blares at 6:00 AM.'),
        ];
        expect(keptTexts(messages)).toEqual(['I set the alarm for 6 am and go to sleep.', 'The alarm blares at 6:00 AM.']);
        expect(planPruning(messages).removals.map(removal => removal?.reason ?? null))
            .toEqual(['OOC message', 'meta reply', null, 'tool calls', null]);
    });

    it('leaves a session resume\'s next message when it is the user\'s', () => {
        const messages = [user('[OOC: SESSION_RESUME] state'), user('I smile as I find the chip.'), ai('The journey back is quiet.')];
        expect(keptTexts(messages)).toEqual(['I smile as I find the chip.', 'The journey back is quiet.']);
    });

    it('removes a query and an answer that reads as meta, and keeps an answer told in the story', () => {
        const messages = [
            ai('Morning light.'),
            user('[OOC: Query] Isnt Math 151 a prerequisite?'),
            ai('**Correction and Clarification:** You are absolutely correct.'),
            user('[OOC: Query] What is on the menu?'),
            ai('The waitress scribbles on her pad, not looking up.'),
        ];
        expect(keptTexts(messages)).toEqual(['Morning light.', 'The waitress scribbles on her pad, not looking up.']);
    });

    it('removes a writeback, a command and their replies, whatever the reply reads like', () => {
        const messages = [
            ai('Night falls.'),
            user('[OOC: WRITEBACK]'),
            ai('Alex passed both exams and moved into the loft.'),
            user('!updatesheet Alex Hiro'),
            ai('Alex Hiro is a determined student.'),
        ];
        expect(keptTexts(messages)).toEqual(['Night falls.']);
    });

    it('removes an AI message that opens on a tag, outside any reply', () => {
        expect(keptTexts([user('I sit down.'), ai('[UPDATED_EVIDENCE] **TYPE:** CONTRACT'), ai('He nods.')])).toEqual(['I sit down.', 'He nods.']);
    });

    it('keeps the story reply to an instruction, and flags the earlier reply it rewrites', () => {
        const before = 'Vance slammed the laptop shut and stormed out of the loft, leaving Alex alone with the humming server rack.';
        const after = 'Vance closed the laptop slowly and walked out of the loft, leaving Alex alone with the humming server rack.';
        const messages = [user('I wait.'), ai(before), user('[OOC: VIOLATION] Vance would never slam it.'), ai(after)];
        const pruned = pruneChat(messages);
        expect(texts(pruned.parts.flat())).toEqual(['I wait.', before, after]);
        expect(pruned.rewrites).toHaveLength(1);
        expect(pruned.rewrites[0]).toMatchObject({ index: 1, replyIndex: 3, tag: 'VIOLATION', at: { part: 1, id: 1 } });
    });

    it('flags nothing when the story reply goes on to something new', () => {
        const messages = [user('I wait.'), ai('The rain stops over the river.'), user('[OOC: REMINDER] It is Tuesday.'), ai('Tuesday classes start early; the lecture hall fills.')];
        expect(pruneChat(messages).rewrites).toEqual([]);
    });
});

describe('an OOC note before the story', () => {
    const story = 'Mikhail processes the request with visible consideration. [9:15 AM, Tuesday, April 18, 2000]';

    it('takes the note out and keeps the story after it, past a separator', () => {
        expect(storyAfterOocNote(`[OOC: Acknowledged. I will not invent [new] details.]\n\n***\n\n${story}`)).toBe(story);
    });

    it('finds no story in an answer, a reminder, or text without a story time stamp', () => {
        expect(storyAfterOocNote('[OOC: CORRECTION] You\'re right. It was 9:15 AM, April 18, 2000.')).toBeNull();
        expect(storyAfterOocNote('[OOC: Reminder] This is a gentle periodic reminder. Do not make up facts.')).toBeNull();
        expect(storyAfterOocNote(story)).toBeNull();
    });

    it('trims a story reply to an instruction and an AI note outside a reply, but not a writeback\'s reply', () => {
        const messages = [
            user('I wait.'),
            ai('The rain stops.'),
            user('[OOC: VIOLATION] Do not invent details.'),
            ai(`[OOC: Acknowledged.]\n---\n${story}`),
            ai(`[OOC: Correction acknowledged.] ${story}`),
            user('[OOC: WRITEBACK]'),
            ai(`[OOC: Writing back.] ${story}`),
        ];
        const pruned = pruneChat(messages);
        expect(texts(pruned.parts.flat())).toEqual(['I wait.', 'The rain stops.', story, story]);
        expect(pruned.trimmed.map(({ index }) => index)).toEqual([3, 4]);
        expect(pruned.counts.notesTrimmed).toBe(2);
        expect(reviewMessagesOf(pruned).filter(message => message.mes.startsWith('⟦trimmed'))[0].mes).toContain('[OOC: Acknowledged.]');
    });
});

describe('pruneChat', () => {
    it('shows hidden story again and says where each removed message sat', () => {
        const messages = [user('Hi.', { is_system: true }), user('[OOC: NOTE] fyi'), ai('Hello.', { is_system: true })];
        const pruned = pruneChat(messages);
        expect(pruned.parts.flat().map(message => message.is_system)).toEqual([false, false]);
        expect(pruned.counts).toMatchObject({ messages: 3, kept: 2, removed: 1, shownAgain: 2, byReason: { 'OOC message': 1 } });
        expect(pruned.removed[0].before).toEqual({ part: 1, id: 1, isAtEnd: false });
    });

    it('splits into parts that end before a user message', () => {
        const messages = Array.from({ length: 10 }, (_, k) => (k % 2 ? ai(`a${k}`) : user(`u${k}`)));
        expect(partStartsOf(messages, 5)).toEqual([0, 4, 8]);
        const pruned = pruneChat(messages, { partSize: 5 });
        expect(pruned.parts.map(part => part.length)).toEqual([4, 4, 2]);
        expect(pruned.parts.every(part => part[0].is_user)).toBe(true);
    });
});

describe('reviewMessagesOf', () => {
    it('lists the removed messages but tool calls, and the flagged ones, each with why and where', () => {
        const before = 'Vance slammed the laptop shut and stormed out of the loft, leaving Alex alone with the server rack.';
        const messages = [
            user('I wait.'),
            ai(before),
            ai('<details><summary>Tool calls</summary></details>'),
            user('[OOC: VIOLATION] Vance would never slam it.'),
            ai('Vance closed the laptop slowly and walked out of the loft, leaving Alex alone with the server rack.'),
        ];
        const review = reviewMessagesOf(pruneChat(messages));
        expect(review.map(message => message.mes.split('\n')[0])).toEqual([
            expect.stringMatching(/^⟦check: the story reply after \[VIOLATION\] shares \d+% of its words .* pruned #1⟧$/),
            '⟦removed: OOC message [VIOLATION] · it sat before pruned #2⟧',
        ]);
        expect(review[1].mes).toContain('[OOC: VIOLATION] Vance would never slam it.');
    });

    it('names the part when the pruned chat is split', () => {
        const messages = [...Array.from({ length: 6 }, (_, k) => (k % 2 ? ai(`a${k}`) : user(`u${k}`))), user('[OOC: QUERY] ?'), ai('**QUERY MODE** answer')];
        const review = reviewMessagesOf(pruneChat(messages, { partSize: 4 }));
        expect(review[0].mes.split('\n')[0]).toBe('⟦removed: OOC message [QUERY] · it sat at the end⟧');
        expect(review[1].mes.split('\n')[0]).toBe('⟦removed: meta reply [QUERY] · it sat at the end⟧');
    });
});

describe('sharedWordShare', () => {
    it('is the share of the words either text has', () => {
        expect(sharedWordShare('alpha beta gamma', 'alpha beta delta')).toBeCloseTo(0.5);
        expect(sharedWordShare('', '')).toBe(0);
    });
});
