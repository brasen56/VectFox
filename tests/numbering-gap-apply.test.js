/**
 * Line up message numbers, as the AutoSync page runs it (numbering-gap.js): the gap goes on the last message EventBase
 * read and the chat is saved, the auto-sync start point moves with the message it names, nothing changes while a run
 * reads the chat, a gap a message source would not keep is taken back, and Remove padding puts the numbers back.
 * Story order is the real one; the status, the window record, the runs and the save are stubbed.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NUMBERING_GAP_KEY, storyOrderOf } from '../src/shared/chat-messages-core.js';
import { sourceMessageHashes } from '../src/features/eventbase/eventbase-message-hash.js';

const state = vi.hoisted(() => ({
    chat: [], askSources: null, readHashes: new Set(), tip: 10, marker: undefined,
    isAutoSyncGoingOn: false, isVectorizeRunGoingOn: false, saves: 0, startPoints: [],
}));

vi.mock('../src/sillytavern/log.js', () => ({ log: { lifecycle: vi.fn(), warn: vi.fn(), verbose: vi.fn() } }));
vi.mock('../src/sillytavern/chat.js', () => ({ getCurrentChatId: () => 'chat', saveOpenChat: vi.fn(async () => { state.saves++; }) }));
vi.mock('../src/shared/chat-messages.js', async () => {
    const core = await import('../src/shared/chat-messages-core.js');
    return { storyMessages: () => core.storyOrderOf(state.chat, { chatMetadata: {}, askSources: state.askSources }).messages };
});
vi.mock('../src/features/eventbase/content-vectorizer.js', () => ({ isVectorizeRunGoingOn: () => state.isVectorizeRunGoingOn }));
vi.mock('../src/features/eventbase/eventbase-chat-sync.js', () => ({
    isAutoSyncGoingOn: () => state.isAutoSyncGoingOn,
    setAutoSyncStartPoint: vi.fn((registryKey, marker) => { state.startPoints.push(marker); state.marker = marker; return marker; }),
}));
vi.mock('../src/features/eventbase/eventbase-store.js', () => ({
    loadEventWindows: async () => ({ isRead: true }),
    liveMessageReadCheckOf: () => hash => state.readHashes.has(hash),
}));
vi.mock('../src/features/eventbase/eventbase-workflow.js', () => ({
    getChatAutoSyncStatus: async () => ({ registryKey: 'qdrant:chat', vectorizationTip: state.tip, markerValue: state.marker }),
}));

const { lineUpMessageNumbers, numberingGapStateOf, removeNumberingGaps } = await import('../src/features/eventbase/numbering-gap.js');

const message = mes => ({ name: 'A', is_user: false, mes, extra: {} });
const storyLength = () => storyOrderOf(state.chat, { chatMetadata: {}, askSources: state.askSources }).messages.length;
const markRead = (...messages) => messages.forEach(held => sourceMessageHashes(held).forEach(hash => state.readHashes.add(hash)));

beforeEach(() => {
    state.chat = ['0', '1', '2', '3', '4'].map(message);
    markRead(...state.chat.slice(0, 3));
    Object.assign(state, { askSources: null, tip: 10, marker: undefined, isAutoSyncGoingOn: false, isVectorizeRunGoingOn: false, saves: 0, startPoints: [] });
});

describe('lineUpMessageNumbers', () => {
    it('keeps the gap on the last message read and saves the chat, so the next message is numbered at the tip', async () => {
        const result = await lineUpMessageNumbers({});
        expect(result).toEqual({ count: 7, gapCount: 7, anchorIndex: 2, startPoint: null });
        expect(state.chat[2].extra[NUMBERING_GAP_KEY]).toEqual({ count: 7, hashes: sourceMessageHashes(state.chat[2]) });
        expect(state.saves).toBe(1);
        const story = storyOrderOf(state.chat, { chatMetadata: {}, askSources: null }).messages;
        expect(story.indexOf(state.chat[3])).toBe(10);
    });

    it('moves a start point past the last message read with the message it names', async () => {
        state.marker = 4;
        const result = await lineUpMessageNumbers({});
        expect(result.startPoint).toEqual({ from: 4, to: 11 });
        expect(state.startPoints).toEqual([11]);
    });

    it('adds nothing a second time, and saves nothing', async () => {
        await lineUpMessageNumbers({});
        expect(await lineUpMessageNumbers({})).toEqual({ reason: 'lined-up' });
        expect(state.saves).toBe(1);
        expect(numberingGapStateOf({ registryKey: 'qdrant:chat', vectorizationTip: 10 }).gaps).toEqual([{ index: 2, count: 7 }]);
    });

    it.each([
        ['auto-sync', 'isAutoSyncGoingOn'],
        ['a Vectorize Content run', 'isVectorizeRunGoingOn'],
    ])('changes nothing while %s reads the chat', async (_, flag) => {
        state[flag] = true;
        await expect(lineUpMessageNumbers({})).rejects.toThrow(/reading this chat/);
        expect(state.chat[2].extra[NUMBERING_GAP_KEY]).toBeUndefined();
        expect(state.saves).toBe(0);
    });

    it('takes the gap back when a message source answers with copies, which keep no change', async () => {
        const summary = message('summary');
        const originals = ['0', '1', '2'].map(message);
        state.chat = [summary, message('3')];
        state.readHashes = new Set();
        markRead(...originals);
        state.askSources = held => (held === summary ? { owner: 'copies', originals: originals.map(original => ({ ...original, extra: {} })) } : null);
        await expect(lineUpMessageNumbers({})).rejects.toThrow(/does not keep changes/);
        expect(storyLength()).toBe(4);
        expect(state.saves).toBe(0);
    });
});

describe('removeNumberingGaps', () => {
    it('takes every gap out, saves, and moves the start point back to its message', async () => {
        state.marker = 4;
        await lineUpMessageNumbers({});
        const result = await removeNumberingGaps({});
        expect(result).toEqual({ count: 7, gapCount: 1, startPoint: { from: 11, to: 4 } });
        expect(state.chat[2].extra[NUMBERING_GAP_KEY]).toBeUndefined();
        expect(storyLength()).toBe(5);
        expect(state.saves).toBe(2);
    });

    it('saves nothing when there is no gap', async () => {
        expect(await removeNumberingGaps({})).toEqual({ count: 0, gapCount: 0, startPoint: null });
        expect(state.saves).toBe(0);
    });
});
