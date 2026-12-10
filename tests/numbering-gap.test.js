/**
 * Line up message numbers: a numbering gap kept on a message (numberingGapOf) adds places right after it in story
 * order, each read under the hashes the message was read under, so the messages after it count on from the tip and
 * the gap reads as read. planNumberingGap works out where it goes and how the auto-sync start point moves with it;
 * planNumberingGapRemoval takes it out again.
 */

import { describe, it, expect } from 'vitest';
import { NUMBERING_GAP_KEY, isArchivedMessage, numberingGapOf, storyOrderOf } from '../src/shared/chat-messages-core.js';
import { NUMBERING_GAP_REASON, numberingGapsIn, planNumberingGap, planNumberingGapRemoval } from '../src/features/eventbase/numbering-gap-core.js';

const message = (mes, extra) => ({ name: 'A', is_user: false, mes, ...(extra ? { extra } : {}) });
const withGap = (mes, count, hashes = ['h']) => message(mes, { [NUMBERING_GAP_KEY]: { count, hashes } });
const read = (chat, askSources = null) => storyOrderOf(chat, { chatMetadata: {}, askSources });

describe('numberingGapOf', () => {
    it('reads a gap with a whole count and hashes', () => {
        expect(numberingGapOf(withGap('a', 3, ['1', 2]))).toEqual({ count: 3, hashes: ['1', 2] });
    });

    it.each([
        ['no extra', message('a')],
        ['no count', message('a', { [NUMBERING_GAP_KEY]: { hashes: ['h'] } })],
        ['a zero count', withGap('a', 0)],
        ['a fractional count', withGap('a', 1.5)],
        ['a count too big to be one VectFox wrote', withGap('a', 1_000_001)],
        ['no hashes', withGap('a', 2, [])],
        ['a blank hash', withGap('a', 2, ['  '])],
    ])('reads %s as no gap', (_, held) => {
        expect(numberingGapOf(held)).toBeNull();
    });
});

describe('storyOrderOf with a numbering gap', () => {
    it('puts the gap\'s places right after its message, each a placeholder read under the gap\'s hashes', () => {
        const { messages, places } = read([message('a'), withGap('b', 3, ['hb', 'hb-whole']), message('c')]);
        expect(messages).toHaveLength(6);
        expect(messages[1].mes).toBe('b');
        for (const placeholder of messages.slice(2, 5)) {
            expect(isArchivedMessage(placeholder)).toBe(true);
            expect(placeholder.hashes).toEqual(['hb', 'hb-whole']);
        }
        expect(messages[5].mes).toBe('c');
        expect(places).toEqual([
            { isSummary: false, start: 0, end: 1 },
            { isSummary: false, start: 1, end: 5 },
            { isSummary: false, start: 5, end: 6 },
        ]);
    });

    it('makes new placeholders on each read, so nothing shares one', () => {
        const chat = [withGap('a', 2)];
        const first = read(chat).messages;
        const second = read(chat).messages;
        expect(first[1]).not.toBe(first[2]);
        expect(first[1]).not.toBe(second[1]);
        expect(first[1].hashes).not.toBe(first[2].hashes);
    });

    it('keeps a gap on a message a summary stands for, inside the summary\'s places', () => {
        const summary = message('summary');
        const askSources = held => (held === summary ? { owner: 'test', originals: [message('o1'), withGap('o2', 2)] } : null);
        const { messages, places } = read([summary, message('after')], askSources);
        expect(messages.map(held => held.mes ?? 'placeholder')).toEqual(['o1', 'o2', 'placeholder', 'placeholder', 'after']);
        expect(places[0]).toEqual({ isSummary: true, start: 0, end: 4 });
    });

    it('gives a message with no text no place and no gap', () => {
        const { messages } = read([withGap('   ', 4), message('a')]);
        expect(messages.map(held => held.mes)).toEqual(['a']);
    });
});

describe('planNumberingGap', () => {
    const chatOf = (...texts) => texts.map(text => message(text));
    const readUpTo = last => held => held.archived === true || Number(held.mes) <= last;

    it('puts the gap after the last message read, so the next is numbered at the tip', () => {
        const messages = chatOf('0', '1', '2', '3', '4');
        const plan = planNumberingGap({ messages, isRead: readUpTo(2), tip: 10 });
        expect(plan).toMatchObject({ anchorIndex: 2, lastReadIndex: 2, count: 7, gapCount: 7, marker: null });
        expect(plan.anchor).toBe(messages[2]);
    });

    it('moves a start point past the last message read along with the messages', () => {
        const messages = chatOf('0', '1', '2', '3', '4');
        expect(planNumberingGap({ messages, isRead: readUpTo(2), tip: 10, marker: 3 }).marker).toEqual({ from: 3, to: 10 });
        expect(planNumberingGap({ messages, isRead: readUpTo(2), tip: 10, marker: 5 }).marker).toEqual({ from: 5, to: 12 });
        expect(planNumberingGap({ messages, isRead: readUpTo(2), tip: 10, marker: 2 }).marker).toBeNull();
    });

    it('grows the gap already there when its last place is the last one read', () => {
        const chat = [message('0'), withGap('1', 3), message('5')];
        const { messages } = read(chat);
        const plan = planNumberingGap({ messages, isRead: readUpTo(1), tip: 9 });
        expect(plan).toMatchObject({ anchorIndex: 1, lastReadIndex: 4, count: 4, gapCount: 7 });
        expect(plan.anchor).toBe(chat[1]);
    });

    it('is lined up once the gap reaches the tip, so a second run adds nothing', () => {
        const { messages } = read([message('0'), withGap('1', 8), message('10')]);
        expect(messages).toHaveLength(11);
        expect(planNumberingGap({ messages, isRead: readUpTo(1), tip: 10 })).toEqual({ reason: NUMBERING_GAP_REASON.linedUp });
    });

    it('says why there is nothing to line up', () => {
        const messages = chatOf('0', '1');
        expect(planNumberingGap({ messages, isRead: () => true, tip: undefined })).toEqual({ reason: NUMBERING_GAP_REASON.noTip });
        expect(planNumberingGap({ messages, isRead: () => false, tip: 5 })).toEqual({ reason: NUMBERING_GAP_REASON.nothingRead });
        expect(planNumberingGap({ messages, isRead: () => true, tip: 2 })).toEqual({ reason: NUMBERING_GAP_REASON.linedUp });
    });

    it('leaves an archived message\'s placeholders alone when one is the last read', () => {
        const messages = [message('0'), { archived: true, name: '', is_user: false, hashes: ['x'] }, message('2')];
        expect(planNumberingGap({ messages, isRead: held => held !== messages[2], tip: 9 }))
            .toEqual({ reason: NUMBERING_GAP_REASON.archivedLast });
    });
});

describe('planNumberingGapRemoval', () => {
    it('frees every gap\'s places and moves the start point back to the message it named', () => {
        const { messages } = read([message('a'), withGap('b', 3), message('c'), withGap('d', 2), message('e')]);
        expect(numberingGapsIn(messages).map(({ index, count }) => ({ index, count }))).toEqual([{ index: 1, count: 3 }, { index: 6, count: 2 }]);
        expect(planNumberingGapRemoval(messages, 9)).toMatchObject({ count: 5, marker: { from: 9, to: 4 } });
        expect(planNumberingGapRemoval(messages, 5)).toMatchObject({ marker: { from: 5, to: 2 } });
        expect(planNumberingGapRemoval(messages, 1).marker).toBeNull();
    });

    it('moves a start point inside a gap to the first message after the gap\'s message', () => {
        const { messages } = read([message('a'), withGap('b', 3), message('c')]);
        expect(planNumberingGapRemoval(messages, 3).marker).toEqual({ from: 3, to: 2 });
    });

    it('has nothing to free in a chat without gaps', () => {
        expect(planNumberingGapRemoval([message('a')], 1)).toEqual({ gaps: [], count: 0, marker: null });
    });
});
