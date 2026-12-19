/**
 * A run on a window record that keeps only what its collection cannot show (InternalProject/Vectfox/plans/
 * eventbase-window-record.md): once trimmed, a run reads no window the events show; it stops before reading when the
 * record was trimmed and the events cannot be read, and goes on with the record alone when it never was; a window whose
 * only event was removed stays read.
 *
 * Drives the real runEventBaseIngestion with the real window record and the windows its events show; only ST, the LLM
 * extractor and the vector backend are stubbed. The stub backend keeps its points in `state.points`.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';

const state = vi.hoisted(() => ({
    extensionSettings: { vectfox: {} },
    points: [],
    clock: 1000,
    // The open chat, which story order reads (src/shared/chat-messages.js).
    chat: [],
    isListingRefused: false,
}));

vi.mock('../../../../../script.js', () => ({
    setExtensionPrompt: vi.fn(), extension_prompts: {}, getCurrentChatId: () => 'record-chat', substituteParams: (s) => s,
    saveSettingsDebounced: vi.fn(), getRequestHeaders: () => ({}),
}));
vi.mock('../../../../extensions.js', () => ({ extension_settings: state.extensionSettings, getContext: () => ({ chat: state.chat, chatMetadata: {} }) }));
vi.mock('../src/shared/collection-ids.js', () => ({
    getChatUUID: () => 'record-chat-uuid',
    parseRegistryKey: (k) => (k.includes(':') ? { backend: k.slice(0, k.indexOf(':')), collectionId: k.slice(k.indexOf(':') + 1) } : { backend: '', collectionId: k }),
    COLLECTION_PREFIXES: { VECTFOX_ARCHIVE_EVENT: 'vf_archiveevent_', VECTFOX_EVENTBASE: 'vf_eventbase_' },
    buildRegistryKey: (id) => `qdrant:${id}`, buildEventBaseCollectionId: () => 'vf_eventbase_record_chat', getRegistryBackend: () => 'qdrant',
    parseCollectionId: () => ({ scope: 'chat' }),
}));
vi.mock('../src/features/collections/collection-loader.js', () => ({
    getCollectionRegistry: () => [], registerCollection: vi.fn(), getCollectionListing: vi.fn(),
    collectionNameOf: registryKey => `💬 Chat: ${registryKey.split('_').pop()}`,
}));
vi.mock('../src/features/vector-backend/vector-api.js', () => ({
    queryCollection: vi.fn(), insertVectorItems: vi.fn(), updateChunkMetadata: vi.fn(),
    deleteVectorItems: vi.fn(async (collectionId, hashes) => {
        state.points = state.points.filter(point => !hashes.includes(point.hash));
    }),
    getSavedHashes: async () => state.points.map(point => point.hash),
}));
vi.mock('../src/shared/constants.js', () => ({ EVENTBASE_PROMPT_TAG: '3_vectfox_eventbase' }));
vi.mock('../src/features/eventbase/eventbase-schema.js', () => ({
    EventBaseFatalError: class extends Error { constructor(message, code = 'fatal') { super(message); this.code = code; } },
    EventBaseExtractionError: class extends Error {}, buildEmbedText: (e) => e.summary,
}));
vi.mock('../src/features/eventbase/eventbase-extractor.js', async () => {
    const { hashSourceMessage } = await import('../src/features/eventbase/eventbase-message-hash.js');
    return {
        extractEvents: vi.fn(async ({ messages, windowStart, windowEnd }) => {
            state.clock += 1000;
            return [{
                event_id: `eb_${state.clock}_${windowStart}_0_t`,
                importance: 5,
                summary: messages.map(message => message.mes).join(' | '),
                source_window_start: windowStart,
                source_window_end: windowEnd,
                source_message_hashes: messages.map(hashSourceMessage),
                window_event_order: 0,
                created_at: state.clock,
            }];
        }),
    };
});
vi.mock('../src/features/eventbase/generation-rate-limiter.js', () => ({ generationRateLimiter: { execute: (run) => run() }, generationRateLimitSettings: () => ({}) }));
vi.mock('../src/features/eventbase/eventbase-chat-collections.js', async () => {
    const { setCollectionMeta } = await import('../src/features/collections/collection-metadata.js');
    return {
        collectionInUse: () => ({ collection: null, reason: 'no-collection', collections: [], lockedElsewhere: [] }),
        noCollectionInUseText: () => null, resolveEventBaseRunTarget: () => null,
        sharedCollectionsLockedHere: () => ({ otherChats: [], archives: [] }),
        useChatCollection: vi.fn(registryKey => setCollectionMeta(registryKey, { scope: 'chat' })),
    };
});
vi.mock('../src/features/eventbase/eventbase-store.js', async (importOriginal) => {
    const original = await importOriginal();
    return {
        ...original,
        insertEvents: vi.fn(async (events) => {
            state.points.push(...events.map(event => ({ hash: original.eventPointHash(event.event_id), text: event.summary, metadata: { ...event, eventbase: true } })));
        }),
    };
});
vi.mock('../src/features/vector-backend/backend-registry.js', () => ({
    getBackend: async () => ({ listChunks: async () => {
        if (state.isListingRefused) throw new Error('Qdrant is not answering');
        return { items: state.points.map(point => ({ hash: point.hash, text: point.text, metadata: point.metadata })) };
    } }),
}));
vi.mock('../src/features/eventbase/eventbase-retrieval.js', () => ({ retrieveEvents: vi.fn() }));
vi.mock('../src/features/eventbase/agentic-retrieval.js', () => ({ retrieveEventsForTurn: vi.fn() }));
vi.mock('../src/features/eventbase/eventbase-injection.js', () => ({ formatEventsForInjectionDetailed: vi.fn() }));
vi.mock('../src/features/collections/collection-metadata.js', async (importOriginal) => ({
    ...(await importOriginal()),
    isCollectionEnabled: () => true, isCollectionActiveHere: () => true,
    setCollectionLock: vi.fn(), getChatLockedCollections: () => [],
}));
vi.mock('../src/shared/progress-tracker.js', () => ({
    progressTracker: new Proxy({}, { get: (methods, name) => (methods[name] ??= vi.fn()) }),
}));
vi.mock('../src/sillytavern/log.js', () => ({ log: { lifecycle: vi.fn(), verbose: vi.fn(), trace: vi.fn(), warn: vi.fn(), error: vi.fn(), domain: vi.fn(), enabled: () => false } }));

// SillyTavern modules the feature barrels reach; nothing this test runs uses them. SECRET_KEYS is
// read when embedding/providers.js loads.
vi.mock('../../../../openai.js', () => ({}));
vi.mock('../../../../secrets.js', () => ({ SECRET_KEYS: {} }));
vi.mock('../../../../textgen-settings.js', () => ({}));
vi.mock('../../../../utils.js', () => ({}));
vi.mock('../src/sillytavern/tokenizers.js', () => ({ getTokenCountAsync: vi.fn() }));
vi.mock('../src/features/llm-provider/index.js', () => ({ readOpenRouterModelPrice: vi.fn() }));
vi.mock('../src/features/eventbase/story-arc-links.js', () => ({ readLinkModelPrice: vi.fn() }));

const { runEventBaseIngestion, EVENT_WINDOWS_UNREAD } = await import('../src/features/eventbase/eventbase-workflow.js');
const { clearCachesForDeletedOrImportedCollection, emptyEventBaseCollection, ensureVectorizationTip, getVectorizationTip, keepWindowsOfRemovedEvents, loadEventWindows, prepareForFreshExtraction, readEventBaseProgress, setVectorizationTip, stampAutoSyncMarker } = await import('../src/features/eventbase/eventbase-store.js');
const { extractEvents } = await import('../src/features/eventbase/eventbase-extractor.js');
const { readCollectionHistories, removeCollectionHistory } = await import('../src/features/eventbase/history-backfill.js');

const SETTINGS = { eventbase_window_size: 2, eventbase_window_overlap: 0, eventbase_min_importance_store: 1 };

/** Messages `from` to `to` of the story, inclusive. */
const story = (from, to) => Array.from({ length: to - from + 1 }, (_, i) => ({
    name: (from + i) % 2 === 0 ? 'Bot' : 'User', is_user: (from + i) % 2 === 1, mes: `message ${from + i}`,
}));

let chatNumber = 0;
const newChatUUID = () => `record-chat-uuid-${++chatNumber}`;
const collectionIdOf = chatUUID => `vf_eventbase_record_${chatUUID}`;
const collectionKeyOf = chatUUID => `qdrant:${collectionIdOf(chatUUID)}`;

const vectorize = (messages, chatUUID) => runEventBaseIngestion({
    messages, chatUUID, settings: SETTINGS, isAutoSync: false, parallelWindows: 8, collectionIdOverride: collectionIdOf(chatUUID),
});

/** The first message of each window sent to the extractor, counted from 0. */
const windowsSent = () => extractEvents.mock.calls.map(([{ windowStart }]) => windowStart).sort((a, b) => a - b);

/** As after a page reload: what is in memory of the collection's events is gone, and the next load reads them. */
const reload = chatUUID => clearCachesForDeletedOrImportedCollection(collectionIdOf(chatUUID));

beforeEach(() => {
    globalThis.toastr = { info: vi.fn(), error: vi.fn(), success: vi.fn(), warning: vi.fn() };
    state.points = [];
    state.clock = 1000;
    state.extensionSettings.vectfox = {};
    state.chat = [];
    state.isListingRefused = false;
    vi.clearAllMocks();
});

describe('a run on a record trimmed to what its events cannot show', () => {
    it('keeps successfully extracted empty historical windows through both Start over resets', async () => {
        const chatUUID = newChatUUID();
        await vectorize(story(0, 1), chatUUID);
        const run = { messages: story(20, 23), chatUUID: 'empty-history', settings: SETTINGS,
            collectionIdOverride: collectionIdOf(chatUUID), historyId: 'empty-history' };
        extractEvents.mockResolvedValueOnce([]).mockResolvedValueOnce([]);
        await runEventBaseIngestion(run);
        await emptyEventBaseCollection(collectionKeyOf(chatUUID), SETTINGS, { windowSize: 2 });
        await prepareForFreshExtraction(collectionKeyOf(chatUUID));
        reload(chatUUID);
        extractEvents.mockClear();
        await runEventBaseIngestion(run);
        expect(extractEvents).not.toHaveBeenCalled();
        await vectorize(story(0, 1), chatUUID);
        expect(windowsSent()).toEqual([0]);
    });

    it('lists an all-zero-event history, removes its records and reads it again without moving live progress', async () => {
        const chatUUID = newChatUUID();
        await vectorize(story(0, 1), chatUUID);
        const key = collectionKeyOf(chatUUID);
        extractEvents.mockClear();
        extractEvents.mockResolvedValueOnce([]).mockResolvedValueOnce([]);
        const run = { messages: story(20, 24), chatUUID: 'empty-chat', settings: SETTINGS,
            collectionIdOverride: collectionIdOf(chatUUID), historyId: 'empty-chat', historyFile: 'empty.jsonl',
            includePartialTail: true, windowSizeOverride: 4, windowOverlapOverride: 1 };
        await runEventBaseIngestion(run);
        expect(windowsSent()).toEqual([0, 3]);
        expect(state.points).toHaveLength(1);
        reload(chatUUID);
        expect(await readCollectionHistories(collectionIdOf(chatUUID), SETTINGS)).toEqual([
            { historyId: 'empty-chat', historyFile: 'empty.jsonl', eventCount: 0 },
        ]);
        extractEvents.mockClear();
        await runEventBaseIngestion(run);
        expect(extractEvents).not.toHaveBeenCalled();
        expect(await removeCollectionHistory(collectionIdOf(chatUUID), 'empty-chat', SETTINGS)).toBe(0);
        expect(await readCollectionHistories(collectionIdOf(chatUUID), SETTINGS)).toEqual([]);
        expect(readEventBaseProgress(key).historyFiles).toBeUndefined();
        expect(getVectorizationTip(key)).toBe(2);
        reload(chatUUID);
        await runEventBaseIngestion(run);
        expect(windowsSent()).toEqual([0, 3]);
        expect(getVectorizationTip(key)).toBe(2);
    });
    it('reads a history tail, remembers ownership, and resumes by fingerprint without touching the live tip', async () => {
        const chatUUID = newChatUUID();
        await vectorize(story(0, 1), chatUUID);
        extractEvents.mockClear();
        const run = {
            messages: story(20, 24), chatUUID: 'old-chat', settings: SETTINGS,
            collectionIdOverride: collectionIdOf(chatUUID), historyId: 'old-chat', historyFile: 'old.jsonl',
            includePartialTail: true, windowSizeOverride: 4, windowOverlapOverride: 1,
        };
        await runEventBaseIngestion(run);
        expect(windowsSent()).toEqual([0, 3]);
        expect(extractEvents.mock.calls[1][0].windowEnd).toBe(4);
        expect(readEventBaseProgress(collectionKeyOf(chatUUID)).historyWindows['old-chat']).toHaveLength(2);
        expect(getVectorizationTip(collectionKeyOf(chatUUID))).toBe(2);
        extractEvents.mockClear();
        reload(chatUUID);
        await runEventBaseIngestion(run);
        expect(extractEvents).not.toHaveBeenCalled();
    });
    it('a history read again replaces only its own history, even when the live windows hold the same message hashes', async () => {
        const chatUUID = newChatUUID();
        const messages = story(0, 1);
        await vectorize(messages, chatUUID);
        const liveId = state.points[0].metadata.event_id;
        const readHistory = historyId => runEventBaseIngestion({
            messages, chatUUID: historyId, settings: SETTINGS, isReadingAgain: true,
            collectionIdOverride: collectionIdOf(chatUUID), historyId,
        });
        await readHistory('old-a');
        await readHistory('old-b');
        const previousA = state.points.find(point => point.metadata.history_id === 'old-a').metadata.event_id;
        await readHistory('old-a');
        expect(state.points).toHaveLength(3);
        expect(state.points.some(point => point.metadata.event_id === liveId)).toBe(true);
        expect(state.points.some(point => point.metadata.event_id === previousA)).toBe(false);
        expect(state.points.filter(point => point.metadata.history_id === 'old-b')).toHaveLength(1);
    });

    it('stores history without advancing the live tip, then probes and stamps only live positions', async () => {
        const chatUUID = newChatUUID();
        await vectorize(story(0, 1), chatUUID);
        expect(getVectorizationTip(collectionKeyOf(chatUUID))).toBe(2);
        await runEventBaseIngestion({
            messages: story(20, 25), chatUUID: 'old-chat', settings: SETTINGS,
            collectionIdOverride: collectionIdOf(chatUUID), historyId: 'old-chat', historyFile: 'old.jsonl',
        });
        const histories = state.points.filter(point => point.metadata.history_id);
        expect(histories).toHaveLength(3);
        expect(histories.every(point => point.metadata.history_file === 'old.jsonl' && point.metadata.chat_uuid === 'old-chat')).toBe(true);
        expect(getVectorizationTip(collectionKeyOf(chatUUID))).toBe(2);
        // Neither the cold probe nor a far-behind check may read the old chat's six-message tip.
        reload(chatUUID);
        expect(await ensureVectorizationTip(collectionKeyOf(chatUUID), SETTINGS)).toBe(2);
        setVectorizationTip(collectionKeyOf(chatUUID), 2);
        expect(await ensureVectorizationTip(collectionKeyOf(chatUUID), SETTINGS, { commitBoundary: 100, windowSize: 2 })).toBe(2);
        expect(await stampAutoSyncMarker(collectionKeyOf(chatUUID), SETTINGS)).toBe(2);
    });

    it('leaves no live tip after a history-only run and does not fast-forward from a saved live tip', async () => {
        const chatUUID = newChatUUID();
        setVectorizationTip(collectionKeyOf(chatUUID), 4);
        await runEventBaseIngestion({
            messages: story(20, 23), chatUUID: 'old-chat', settings: SETTINGS,
            collectionIdOverride: collectionIdOf(chatUUID), historyId: 'old-chat',
        });
        expect(windowsSent()).toEqual([0, 2]);
        expect(getVectorizationTip(collectionKeyOf(chatUUID))).toBe(4);
        reload(chatUUID);
        // Forget the saved tip too to exercise a collection containing only history.
        delete state.extensionSettings.vectfox.collections[collectionKeyOf(chatUUID)].eventbaseProgress.vectorizationTip;
        expect(await ensureVectorizationTip(collectionKeyOf(chatUUID), SETTINGS)).toBeNull();
    });

    it('reads nothing again: the events show the windows the record dropped', async () => {
        const chatUUID = newChatUUID();
        await vectorize(story(0, 5), chatUUID);
        expect(readEventBaseProgress(collectionKeyOf(chatUUID)).extractedWindows).toHaveLength(3);

        reload(chatUUID);
        await loadEventWindows(collectionKeyOf(chatUUID), SETTINGS);
        expect(readEventBaseProgress(collectionKeyOf(chatUUID))).toMatchObject({ isTrimmed: true });
        expect(readEventBaseProgress(collectionKeyOf(chatUUID)).extractedWindows).toBeUndefined();
        extractEvents.mockClear();

        reload(chatUUID);
        await vectorize(story(0, 7), chatUUID);
        expect(windowsSent()).toEqual([6]);
    });

    it('stops before reading when the events cannot be read, and sends no window', async () => {
        const chatUUID = newChatUUID();
        await vectorize(story(0, 5), chatUUID);
        reload(chatUUID);
        await loadEventWindows(collectionKeyOf(chatUUID), SETTINGS);
        extractEvents.mockClear();

        reload(chatUUID);
        state.isListingRefused = true;
        const stop = await vectorize(story(0, 7), chatUUID).catch(error => error);
        expect(stop).toMatchObject({ code: EVENT_WINDOWS_UNREAD });
        expect(extractEvents).not.toHaveBeenCalled();
        // The user reads the collection by its name; the database's own words are kept for the console.
        expect(stop.message).toContain(`"💬 Chat: ${chatUUID.split('_').pop()}"`);
        expect(stop.message).not.toContain(collectionIdOf(chatUUID));
        expect(stop.message).not.toContain('Qdrant is not answering');
        expect(stop.problem).toContain('Qdrant is not answering');
    });

    it('goes on with the record alone when it was never trimmed, as the record holds every window read', async () => {
        const chatUUID = newChatUUID();
        await vectorize(story(0, 3), chatUUID);
        extractEvents.mockClear();

        reload(chatUUID);
        state.isListingRefused = true;
        await vectorize(story(0, 5), chatUUID);
        expect(windowsSent()).toEqual([4]);
    });

    it('keeps a window read after its only event is removed, so the next run does not write it again', async () => {
        const chatUUID = newChatUUID();
        await vectorize(story(0, 5), chatUUID);
        reload(chatUUID);
        await loadEventWindows(collectionKeyOf(chatUUID), SETTINGS);
        const removed = state.points.filter(point => point.metadata.source_window_start === 0);
        state.points = state.points.filter(point => !removed.includes(point));
        keepWindowsOfRemovedEvents(collectionIdOf(chatUUID), removed.map(point => point.metadata), SETTINGS);
        extractEvents.mockClear();

        reload(chatUUID);
        await vectorize(story(0, 5), chatUUID);
        expect(windowsSent()).toEqual([]);
    });
});
