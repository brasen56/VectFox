import { beforeEach, describe, expect, it, vi } from 'vitest';
import { parseChatFile } from '../src/features/eventbase/content-vectorizer-core.js';
import { storyOrderOf } from '../src/shared/chat-messages-core.js';
import { groupHistoryFiles } from '../src/features/eventbase/history-backfill-core.js';

const state = vi.hoisted(() => ({ events: [], progress: {}, calls: [], refuseDelete: false, failLinks: false, payloadReadable: true }));
vi.mock('../src/shared/collection-ids.js', () => ({ buildRegistryKey: id => `qdrant:${id}` }));
vi.mock('../src/sillytavern/tokenizers.js', () => ({ getTokenCountAsync: async text => text.length }));
vi.mock('../src/sillytavern/log.js', () => ({ log: { warn: vi.fn() } }));
vi.mock('../src/features/llm-provider/index.js', () => ({ readOpenRouterModelPrice: async () => ({ input: 0.000001, output: 0.000002 }) }));
vi.mock('../src/features/text-cleaning/index.js', () => ({ cleanText: text => text }));
vi.mock('../src/features/vector-backend/index.js', () => ({ deleteVectorItems: vi.fn(async (_id, hashes) => {
    state.calls.push('delete');
    if (!state.refuseDelete) state.events = state.events.filter(event => !hashes.includes(event._hash));
}) }));
vi.mock('../src/features/eventbase/eventbase-announcements.js', () => ({ announceEventsRemoved: vi.fn(() => state.calls.push('announce')) }));
vi.mock('../src/features/eventbase/eventbase-schema.js', () => ({ buildExtractionPrompt: () => 'prompt', packTimelineSortKey: vi.fn() }));
vi.mock('../src/features/eventbase/eventbase-store.js', () => ({
    clearWindowCache: vi.fn(() => state.calls.push('clear')),
    countUnreadMessages: hashes => hashes.length - 1,
    isWindowAlreadyExtracted: hashes => hashes.length === 4,
    loadEventWindows: vi.fn(async () => ({ isRead: state.payloadReadable })),
    readEventBaseProgress: () => state.progress,
    readStoredEvents: vi.fn(async () => state.events),
    writeEventBaseProgress: vi.fn((_key, fields) => { state.calls.push('progress'); state.progress = { ...state.progress, ...fields }; }),
}));
vi.mock('../src/features/eventbase/eventbase-write-turns.js', () => ({ writeStoredFields: vi.fn(async () => {
    state.calls.push('links');
    if (state.failLinks) throw new Error('links failed');
}) }));
vi.mock('../src/features/eventbase/story-arc-links.js', () => ({ readLinkModelPrice: async () => ({ input: 0.000001, output: 0.000002 }) }));
vi.mock('../src/features/eventbase/story-language.js', () => ({ readStoryLanguage: () => ({ promptMode: 'default' }) }));

const { describeHistoryBackfill, readCollectionHistories, removeCollectionHistory } = await import('../src/features/eventbase/history-backfill.js');
const { deleteVectorItems } = await import('../src/features/vector-backend/index.js');
const { writeStoredFields } = await import('../src/features/eventbase/eventbase-write-turns.js');
const { loadEventWindows } = await import('../src/features/eventbase/eventbase-store.js');

beforeEach(() => {
    vi.clearAllMocks();
    state.events = [
        { _hash: 1, eventbase: true, event_id: 'history', history_id: 'old', history_file: 'old.jsonl', source_message_hashes: [1, 2] },
        { _hash: 2, eventbase: true, event_id: 'live', story_links: [{ event_id: 'history', type: 'continues' }] },
        { _hash: 3, eventbase: true, event_id: 'other', history_id: 'other' },
    ];
    state.progress = { vectorizationTip: 500, autoSyncStartMarker: 480, windowSize: 4, isTrimmed: true, extractedWindows: ['1,2', '3,4'], historyWindows: { old: ['1,2'] } };
    state.calls = [];
    state.refuseDelete = false;
    state.failLinks = false;
    state.payloadReadable = true;
});

describe('history removal storage', () => {
    it('lists histories independently of StoryArc being enabled', async () => {
        expect(await readCollectionHistories('collection', {})).toHaveLength(2);
    });
    it.each(['extractedWindows', 'unfinishedWindows'])('lists and removes histories with only %s, including legacy ownership without a filename', async field => {
        state.events = [];
        state.progress = { [field]: ['1,2', '3,4'], historyWindows: { empty: ['1,2'], legacy: ['3,4'] }, historyFiles: { empty: 'empty.jsonl' } };
        expect(await readCollectionHistories('collection', {})).toEqual([
            { historyId: 'empty', historyFile: 'empty.jsonl', eventCount: 0 },
            { historyId: 'legacy', historyFile: '', eventCount: 0 },
        ]);
        expect(await removeCollectionHistory('collection', 'empty', {})).toBe(0);
        expect(state.progress[field]).toEqual(['3,4']);
        expect(state.progress.historyFiles).toBeUndefined();
        expect(await readCollectionHistories('collection', {})).toEqual([{ historyId: 'legacy', historyFile: '', eventCount: 0 }]);
        expect(deleteVectorItems).not.toHaveBeenCalled();
    });
    it('drops links first, verifies the delete, invalidates cached windows and preserves the live pointer', async () => {
        expect(await removeCollectionHistory('collection', 'old', {})).toBe(1);
        expect(state.calls).toEqual(['links', 'delete', 'clear', 'progress', 'announce']);
        expect(writeStoredFields).toHaveBeenCalledWith('collection', 2, { story_links: [] }, {});
        expect(state.events.map(event => event.event_id)).toEqual(['live', 'other']);
        expect(state.progress).toMatchObject({ vectorizationTip: 500, autoSyncStartMarker: 480, windowSize: 4, extractedWindows: ['3,4'] });
        expect(loadEventWindows).toHaveBeenCalledWith('qdrant:collection', {});
    });
    it('deletes nothing if link cleanup fails', async () => {
        state.failLinks = true;
        await expect(removeCollectionHistory('collection', 'old', {})).rejects.toThrow('links failed');
        expect(deleteVectorItems).not.toHaveBeenCalled();
        expect(state.calls).toEqual(['links']);
    });
    it('keeps progress when a database silently refuses the delete', async () => {
        state.refuseDelete = true;
        await expect(removeCollectionHistory('collection', 'old', {})).rejects.toThrow('still holds');
        expect(state.progress.extractedWindows).toEqual(['1,2', '3,4']);
        expect(state.calls).toEqual(['links', 'delete']);
    });
    it('refuses hashes-only payloads without any write', async () => {
        state.events = [{ _hash: 1 }];
        await expect(removeCollectionHistory('collection', 'old', {})).rejects.toThrow('payloads');
        expect(state.calls).toEqual([]);
    });
});

describe('history confirmation', () => {
    it.each(['jsonl', 'array', 'chat', 'messages'])('rejects an uploaded %s history with a textless placeholder between ordinary messages', async format => {
        const entries = [{ mes: 'Before' }, { archived: true, hashes: [123] }, { mes: 'After' }];
        const text = format === 'jsonl' ? [{ chat_metadata: { integrity: 'old' } }, ...entries].map(JSON.stringify).join('\n')
            : JSON.stringify(format === 'array' ? entries : { [format]: entries });
        const parsed = parseChatFile(text, format === 'jsonl' ? 'jsonl' : 'json', { isHistory: true });
        const messages = storyOrderOf(parsed.messages, { chatMetadata: parsed.metadata?.chat_metadata ?? {} }).messages;
        expect(messages).toHaveLength(3);
        expect(messages[1]).toMatchObject(entries[1]);
        const chats = groupHistoryFiles([{ archiveUUID: 'old', filename: 'old.jsonl', messages }]);
        await expect(describeHistoryBackfill({ chats, collection: { registryKey: 'qdrant:collection', collectionId: 'collection' },
            settings: { eventbase_timeline_source: 'story_time' }, windowSize: 4 })).rejects.toThrow('Restore their messages');
    });
    const plan = settings => describeHistoryBackfill({
        chats: [{ historyId: 'old', historyFile: 'old.jsonl', filenames: ['old.jsonl'], messages: Array.from({ length: 5 }, (_, i) => ({ mes: `message ${i}` })) }],
        collection: { registryKey: 'qdrant:collection', collectionId: 'collection', name: 'In use' }, windowSize: 4,
        settings: { eventbase_timeline_source: 'story_time', eventbase_window_overlap: 1, generation_rate_limit_calls: 3, generation_rate_limit_interval: 30, ...settings },
    });
    it('counts unread windows, including the shorter tail, and explains when linking runs', async () => {
        const lines = await plan({});
        expect(lines).toContainEqual({ text: 'Chats / messages / unread windows (one extraction call each)', name: '1 / 5 / 1' });
        expect(lines.some(line => line.text.includes('No links run automatically'))).toBe(true);
        expect(lines.some(line => line.name?.includes('current rate limit'))).toBe(true);
        expect(deleteVectorItems).not.toHaveBeenCalled();
    });
    it('includes resumed undecided history and thread starts in the automatic linking estimate', async () => {
        state.events.push({ _hash: 4, eventbase: true, story_links: [] });
        const lines = await plan({ story_arc_mode_enabled: true, vector_backend: 'qdrant' });
        expect(lines.some(line => line.text.includes('After extraction, StoryArc links'))).toBe(true);
        expect(lines.some(line => line.text.includes('1 pending history events and 1 thread starts'))).toBe(true);
    });
    it('refuses non-story ordering before reading the collection', async () => {
        await expect(plan({ eventbase_timeline_source: 'message' })).rejects.toThrow('Story date');
        expect(loadEventWindows).not.toHaveBeenCalled();
    });
    it('refuses an unreadable window record', async () => {
        state.payloadReadable = false;
        await expect(plan({})).rejects.toThrow('windows');
    });
});