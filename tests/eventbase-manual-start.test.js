/** A manual start is saved only for the open chat's collection in use, without touching stored coverage. */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const host = vi.hoisted(() => ({ chatId: 'chat-a', registryKey: 'qdrant:chat-a', count: 389, write: vi.fn() }));
vi.mock('../src/sillytavern/chat.js', () => ({ getCurrentChatId: () => host.chatId }));
vi.mock('../src/sillytavern/generation.js', () => ({ is_send_press: false }));
vi.mock('../src/sillytavern/settings.js', () => ({ extension_settings: { vectfox: {} } }));
vi.mock('../src/sillytavern/log.js', () => ({ log: { lifecycle: vi.fn() } }));
vi.mock('../src/shared/chat-messages.js', () => ({ storyMessages: () => Array.from({ length: host.count }) }));
vi.mock('../src/shared/collection-ids.js', () => ({ getChatUUID: () => 'chat-uuid' }));
vi.mock('../src/shared/progress-tracker.js', () => ({ progressTracker: {} }));
vi.mock('../src/shared/model-config-notifier.js', () => ({ isInvalidModelConfigError: vi.fn(), notifyInvalidModel: vi.fn() }));
vi.mock('../src/features/vector-backend/index.js', () => ({ isBackendAvailable: vi.fn() }));
vi.mock('../src/features/eventbase/eventbase-chat-collections.js', () => ({
    collectionInUse: () => ({ collection: host.registryKey ? { registryKey: host.registryKey } : null }),
    showNoCollectionInUse: vi.fn(),
}));
vi.mock('../src/features/eventbase/eventbase-store.js', () => ({ pauseCollectionAutoSync: vi.fn(), writeEventBaseProgress: host.write }));
vi.mock('../src/features/eventbase/eventbase-workflow.js', () => ({
    EVENT_WINDOWS_UNREAD: 'unread', SLOW_EXTRACTION_ADVICE: '', countUnfinishedWindows: vi.fn(),
    getAutoSyncWindowSize: vi.fn(), notifyUnfinishedWindows: vi.fn(), runEventBaseIngestion: vi.fn(),
}));

import { setAutoSyncStartPoint } from '../src/features/eventbase/eventbase-chat-sync.js';

beforeEach(() => {
    vi.clearAllMocks();
    host.chatId = 'chat-a';
    host.registryKey = 'qdrant:chat-a';
});

describe('setting a manual auto-sync start', () => {
    it('saves an exact index, including an odd index and the chat end, with a content check pending', () => {
        for (const [given, marker] of [['348', 348], [347, 347], [389, 389], [0, 0]]) {
            expect(setAutoSyncStartPoint(host.registryKey, given, {})).toBe(marker);
            expect(host.write).toHaveBeenLastCalledWith(host.registryKey, { autoSyncStartMarker: marker, autoSyncRecheckFrom: marker });
        }
    });

    it.each(['', ' ', -1, 390, 1.5, NaN, Infinity, null, false, '348oops'])('rejects invalid index %s without writing', value => {
        expect(() => setAutoSyncStartPoint(host.registryKey, value, {})).toThrow(RangeError);
        expect(host.write).not.toHaveBeenCalled();
    });

    it('rejects a stale collection or a missing chat or collection', () => {
        expect(() => setAutoSyncStartPoint('qdrant:old-chat', 348, {})).toThrow('collection in use');
        host.chatId = null;
        expect(() => setAutoSyncStartPoint(host.registryKey, 348, {})).toThrow('open chat');
        host.chatId = 'chat-a';
        host.registryKey = null;
        expect(() => setAutoSyncStartPoint('qdrant:chat-a', 348, {})).toThrow('collection in use');
        expect(host.write).not.toHaveBeenCalled();
    });
});
