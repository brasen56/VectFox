/**
 * Archived messages: a summarizer that moves the messages a summary stands for out of the chat keeps a placeholder in
 * each one's place (isArchivedMessage, chat.placeholdersOf() in the public API). A placeholder takes its message's
 * place in story order and is read under its message's hashes, so no message number moves and nothing read reads as
 * new; it has no text, so no run sends a window holding one to the model, or marks that window read.
 *
 * The runs drive the real runEventBaseIngestion with the real fingerprint record, as
 * eventbase-start-from-message.test.js does; only ST, the LLM extractor and the vector backend are stubbed.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';

const state = vi.hoisted(() => ({
    extensionSettings: { vectfox: {} },
    points: [],
    clock: 1000,
}));

vi.mock('../../../../../script.js', () => ({
    setExtensionPrompt: vi.fn(), extension_prompts: {}, getCurrentChatId: () => 'archived-chat', substituteParams: (s) => s,
    saveSettingsDebounced: vi.fn(), getRequestHeaders: () => ({}),
}));
vi.mock('../../../../extensions.js', () => ({ extension_settings: state.extensionSettings, getContext: () => ({ chat: [] }) }));
vi.mock('../src/shared/collection-ids.js', () => ({
    getChatUUID: () => 'archived-uuid', parseRegistryKey: (k) => ({ collectionId: k }),
    COLLECTION_PREFIXES: { VECTFOX_ARCHIVE_EVENT: 'vf_archiveevent_', VECTFOX_EVENTBASE: 'vf_eventbase_' },
    buildRegistryKey: (id) => `qdrant:${id}`, buildEventBaseCollectionId: () => 'vf_eventbase_archived', getRegistryBackend: () => 'qdrant',
    parseCollectionId: () => ({ scope: 'chat' }),
}));
vi.mock('../src/features/collections/collection-loader.js', () => ({ getCollectionRegistry: () => [], registerCollection: vi.fn(), getCollectionListing: vi.fn() }));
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
// The chat's collections: the run's collection is put in use in the chat (eventbase-collection-in-use.test.js holds the rule).
vi.mock('../src/features/eventbase/eventbase-chat-collections.js', async () => {
    const { setCollectionMeta } = await import('../src/features/collections/collection-metadata.js');
    return {
        collectionInUse: () => ({ collection: null, reason: 'no-collection', collections: [], lockedElsewhere: [] }),
        noCollectionInUseText: () => null, resolveEventBaseRunTarget: () => null,
        sharedCollectionsLockedHere: () => ({ otherChats: [], archives: [] }),
        // In use in the chat: scoped to chats, as the real one leaves it.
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
    getBackend: async () => ({ listChunks: async () => ({ items: state.points.map(point => ({ hash: point.hash, text: point.text, metadata: point.metadata })) }) }),
}));
vi.mock('../src/features/eventbase/eventbase-retrieval.js', () => ({ retrieveEvents: vi.fn() }));
vi.mock('../src/features/eventbase/agentic-retrieval.js', () => ({ retrieveEventsForTurn: vi.fn() }));
vi.mock('../src/features/eventbase/eventbase-injection.js', () => ({ formatEventsForInjectionDetailed: vi.fn() }));
// The real records, where each collection keeps its pointer; locks and pauses are left out.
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

const { runEventBaseIngestion } = await import('../src/features/eventbase/eventbase-workflow.js');
const { windowFingerprintsOf } = await import('../src/features/eventbase/eventbase-store.js');
const { hashSourceMessage, placeholderOf, sourceMessageHashes } = await import('../src/features/eventbase/eventbase-message-hash.js');
const { extractEvents } = await import('../src/features/eventbase/eventbase-extractor.js');
const { isArchivedMessage, storyOrderOf } = await import('../src/shared/chat-messages-core.js');
const { messageSourceAnswerOf } = await import('../src/features/public-api/public-api-core.js');

const SETTINGS = { eventbase_window_size: 2, eventbase_window_overlap: 0, eventbase_min_importance_store: 1 };

const buildChat = (count) => Array.from({ length: count }, (_, i) => ({
    name: i % 2 === 0 ? 'Bot' : 'User', is_user: i % 2 === 1, mes: `message ${i}\n\nThe lamp is lit.`,
}));
/** The chat with the messages from `from` up to `to` (not included) archived: placeholders in their places. */
const archived = (chat, from, to) => chat.map((message, i) => (i >= from && i < to ? placeholderOf(message) : message));

let chatNumber = 0;
const newChatUUID = () => `archived-uuid-${++chatNumber}`;
const collectionIdOf = chatUUID => `vf_eventbase_archived_${chatUUID}`;

const run = (messages, chatUUID, options = {}) => runEventBaseIngestion({
    messages, chatUUID, settings: SETTINGS, isAutoSync: false, parallelWindows: 8,
    collectionIdOverride: collectionIdOf(chatUUID), ...options,
});

/** The first message of each window sent to the extractor, counted from 0. */
const windowsSent = () => extractEvents.mock.calls.map(([{ windowStart }]) => windowStart).sort((a, b) => a - b);

describe('an archived message\'s placeholder', () => {
    const message = { name: 'Wren', is_user: true, mes: '<p>Wren trims the <b>lantern</b> wick.</p>\n\nThe tide comes in.' };

    it('is read under the hashes its message is, its first as the number EventBase records', () => {
        const placeholder = placeholderOf(message);

        expect(placeholder).toEqual({ archived: true, name: 'Wren', is_user: true, hashes: sourceMessageHashes(message) });
        expect(placeholder.hashes).toHaveLength(2);
        expect(hashSourceMessage(placeholder)).toBe(hashSourceMessage(message));
        expect(sourceMessageHashes(placeholder)).toEqual(sourceMessageHashes(message));
        expect(windowFingerprintsOf([placeholder, message].map(sourceMessageHashes)))
            .toEqual(windowFingerprintsOf([message, message].map(sourceMessageHashes)));
    });

    it('comes back as it is when made again', () => {
        const placeholder = placeholderOf(message);

        expect(placeholderOf(placeholder)).toEqual(placeholder);
    });

    it('takes its message\'s place in story order with no text, where a message with no text takes none', () => {
        const chat = [{ name: 'Bot', mes: 'one' }, placeholderOf(message), { name: 'Bot', mes: '   ' }, { name: 'User', mes: 'two' }];

        const { messages, places } = storyOrderOf(chat, { chatMetadata: {}, askSources: null });

        expect(messages).toEqual([chat[0], chat[1], chat[3]]);
        expect(places.map(({ start, end }) => [start, end])).toEqual([[0, 1], [1, 2], [2, 2], [2, 3]]);
    });

    it('needs its hashes: archived alone, or with hashes that are not, is no placeholder', () => {
        expect(isArchivedMessage({ archived: true })).toBe(false);
        expect(isArchivedMessage({ archived: true, hashes: [] })).toBe(false);
        expect(isArchivedMessage({ archived: true, hashes: [''] })).toBe(false);
        expect(isArchivedMessage({ archived: true, hashes: [{}] })).toBe(false);
        expect(isArchivedMessage({ archived: 'yes', hashes: ['12'] })).toBe(false);
        expect(isArchivedMessage({ archived: true, hashes: ['12', 34] })).toBe(true);
    });

    it('without its hashes makes a message source\'s answer no answer', () => {
        expect(messageSourceAnswerOf([{ archived: true, name: 'Wren' }])).toEqual({ problem: expect.stringContaining('archived message') });
        expect(messageSourceAnswerOf([placeholderOf(message)])).toEqual({ originals: [placeholderOf(message)] });
    });
});

describe('a run over archived messages', () => {
    beforeEach(() => {
        globalThis.toastr = { info: vi.fn(), error: vi.fn(), success: vi.fn(), warning: vi.fn() };
        state.points = [];
        state.clock = 1000;
        state.extensionSettings.vectfox = {};
        vi.clearAllMocks();
    });

    it('reads nothing again once read messages are archived, and keeps every number after them', async () => {
        const chatUUID = newChatUUID();
        const chat = buildChat(8);
        await run(chat, chatUUID);
        extractEvents.mockClear();

        const result = await run(archived(chat, 2, 6), chatUUID);
        await run([...archived(chat, 2, 6), ...buildChat(10).slice(8)], chatUUID);

        expect(result.eventsExtracted).toBe(0);
        expect(windowsSent()).toEqual([8]);
    });

    it('never sends a window holding an unread placeholder, and reads it once its messages are back', async () => {
        const chatUUID = newChatUUID();
        const chat = buildChat(8);

        await run(archived(chat, 3, 5), chatUUID);
        expect(windowsSent()).toEqual([0, 6]);
        expect(extractEvents.mock.calls.flatMap(([{ messages }]) => messages).some(isArchivedMessage)).toBe(false);
        extractEvents.mockClear();

        await run(chat, chatUUID);

        expect(windowsSent()).toEqual([2, 4]);
    });

    it('leaves a window holding a placeholder out of a stretch read again, with its events', async () => {
        const chatUUID = newChatUUID();
        const chat = buildChat(8);
        await run(chat, chatUUID);
        const eventOfWindow2 = state.points.find(point => point.metadata.source_window_start === 2).metadata.event_id;
        extractEvents.mockClear();

        await run(archived(chat, 2, 3), chatUUID, { isReadingAgain: true, startFromMessage: 1, endAtMessage: 8 });

        expect(windowsSent()).toEqual([0, 4, 6]);
        expect(state.points.some(point => point.metadata.event_id === eventOfWindow2)).toBe(true);
    });
});
