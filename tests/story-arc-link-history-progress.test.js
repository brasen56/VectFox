/** @vitest-environment jsdom */
/* global window, document -- jsdom supplies the real progress panel's DOM */

import { beforeEach, afterEach, describe, it, expect, vi } from 'vitest';

const { fetchChunks, callModel, writeFields } = vi.hoisted(() => ({
    fetchChunks: vi.fn(), callModel: vi.fn(), writeFields: vi.fn(),
}));
vi.mock('../src/features/collections/index.js', () => ({ fetchPortableChunks: fetchChunks }));
vi.mock('../src/features/eventbase/agentic-retrieval.js', () => ({
    callLlmForJson: callModel,
    resolveStoryLinkLlmConfig: () => ({ ok: true }),
}));
vi.mock('../src/features/eventbase/eventbase-write-turns.js', () => ({ writeStoredFields: writeFields }));
vi.mock('../src/features/eventbase/eventbase-search.js', () => ({ searchEventCollection: vi.fn() }));
vi.mock('../src/features/eventbase/eventbase-chat-collections.js', () => ({
    collectionInUse: vi.fn(), noCollectionInUseText: vi.fn(),
}));
vi.mock('../src/features/eventbase/story-arc-retrieval.js', () => ({ listStoryEvents: vi.fn() }));
vi.mock('../src/features/llm-provider/index.js', () => ({
    LLM_CALL_FEATURES: { storyArc: 'storyarc' }, readOpenRouterModelPrice: vi.fn(),
}));
vi.mock('../src/shared/model-config-notifier.js', () => ({
    isInvalidModelConfigError: () => false, notifyInvalidModel: vi.fn(),
}));
vi.mock('../src/sillytavern/log.js', () => ({
    log: { verbose: vi.fn(), warn: vi.fn(), lifecycle: vi.fn() },
}));
vi.mock('../src/sillytavern/popup.js', () => ({
    placeOnTopmostModalLayer: panel => document.body.appendChild(panel),
}));

import { generationRateLimiter } from '../src/features/eventbase/generation-rate-limiter.js';
import { progressTracker } from '../src/shared/progress-tracker.js';
import { linkHistoryEvents, runStoryLinkPass } from '../src/features/eventbase/story-arc-links.js';

const settings = {
    eventbase_timeline_source: 'story_time',
    generation_rate_limit_calls: 1,
    generation_rate_limit_interval: 60,
};
const chunk = (hash, extra = {}) => ({
    hash, text: `Event ${hash}`, vector: [1, 0],
    metadata: {
        eventbase: true, event_id: `id${hash}`, source_window_start: hash * 10,
        DateTime: `2000-01-0${hash}T00:00:00.000Z`, ...extra,
    },
});
const runHistory = (shouldStop = () => false, overrides = {}) => linkHistoryEvents({
    collectionId: 'history', historyIds: ['old'], settings: { ...settings, ...overrides }, shouldStop,
});
const errors = () => progressTracker.elements.errors;

beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    window.matchMedia = () => ({ matches: false });
    callModel.mockReset().mockResolvedValue({ links: [] });
    writeFields.mockReset().mockResolvedValue({});
    fetchChunks.mockReset().mockResolvedValue([
        chunk(1, { story_links: [{ event_id: 'earlier', type: 'continues' }] }),
        chunk(2, { history_id: 'old' }), chunk(3, { history_id: 'old' }), chunk(4, { history_id: 'old' }),
    ]);
    progressTracker.show('History extraction');
});

afterEach(() => {
    progressTracker.complete(false, 'Test ended');
    progressTracker.panel?.remove();
    progressTracker.panel = null;
    progressTracker.elements = null;
    clearTimeout(generationRateLimiter.timer);
    generationRateLimiter.timer = null;
    generationRateLimiter.timestamps = [];
    generationRateLimiter.queue = [];
    vi.useRealTimers();
});

describe('history linking with the shared limiter and progress panel', () => {
    it('drops every queued decision on Stop without waiting for the quota or counting failures', async () => {
        await generationRateLimiter.execute(() => {}, { rate_limit_calls: 1, rate_limit_interval: 60 }, 'extraction');
        let stopped = false;
        progressTracker.setCancelHandler(() => { stopped = true; });
        const execute = vi.spyOn(generationRateLimiter, 'execute');
        const running = runHistory(() => stopped);
        await vi.advanceTimersByTimeAsync(0);
        expect(generationRateLimiter.queue).toHaveLength(3);

        progressTracker.requestCancel();
        await vi.advanceTimersByTimeAsync(100);
        const result = await running;
        expect(result.history).toMatchObject({ total: 3, finishedCount: 0, failedCount: 0 });
        expect(result.threadStarts.finishedCount).toBe(0);
        expect(generationRateLimiter.queue).toHaveLength(0);
        expect(generationRateLimiter.timer).toBeNull();
        expect(execute).toHaveBeenCalledTimes(3);
        execute.mockRestore();
        await vi.advanceTimersByTimeAsync(180000);
        expect(callModel).not.toHaveBeenCalled();
        expect(writeFields).not.toHaveBeenCalled();
        expect(progressTracker.stats.errors).toEqual([]);
    });

    it('lets a sent decision finish and save while dropping the other workers\' queued calls', async () => {
        let finishCall;
        callModel.mockImplementationOnce(() => new Promise(resolve => { finishCall = resolve; }));
        let stopped = false;
        const running = runHistory(() => stopped);
        await vi.advanceTimersByTimeAsync(0);
        expect(callModel).toHaveBeenCalledTimes(1);
        expect(generationRateLimiter.queue).toHaveLength(2);
        stopped = true;
        await vi.advanceTimersByTimeAsync(100);
        expect(generationRateLimiter.queue).toHaveLength(0);
        finishCall({ links: [] });
        const result = await running;
        expect(result.history).toMatchObject({ finishedCount: 1, failedCount: 0 });
        expect(writeFields).toHaveBeenCalledExactlyOnceWith('history', 2, { story_links: [] }, settings);
        expect(callModel).toHaveBeenCalledTimes(1);
        expect(vi.getTimerCount()).toBe(1); // Only the panel's time pill remains.
    });

    it('does not retry a sent call after Stop when that call fails', async () => {
        let failCall;
        callModel.mockImplementationOnce(() => new Promise((_resolve, reject) => { failCall = reject; }));
        let stopped = false;
        const running = runHistory(() => stopped);
        await vi.advanceTimersByTimeAsync(0);
        stopped = true;
        failCall(new Error('Connection lost'));
        await vi.advanceTimersByTimeAsync(100);
        await running;
        expect(callModel).toHaveBeenCalledTimes(1);
        expect(writeFields).not.toHaveBeenCalled();
        expect(generationRateLimiter.queue).toHaveLength(0);
    });

    it('also cancels queued decisions from the manual link pass', async () => {
        await generationRateLimiter.execute(() => {}, { rate_limit_calls: 1, rate_limit_interval: 60 });
        const running = runStoryLinkPass({ collectionId: 'history', settings, shouldRelinkDecided: false });
        await vi.advanceTimersByTimeAsync(0);
        expect(generationRateLimiter.queue).toHaveLength(3);
        progressTracker.requestCancel();
        await vi.advanceTimersByTimeAsync(100);
        expect(await running).toEqual({ decidedCount: 0, failedCount: 0, isStopped: true });
        expect(callModel).not.toHaveBeenCalled();
    });

    it.each([false, true])('retains history failure details through reconsideration (empty step: %s)', async (emptyStep) => {
        fetchChunks.mockResolvedValue([
            chunk(1, { story_links: [{ event_id: 'earlier', type: 'continues' }] }),
            chunk(2, { history_id: 'old' }),
            ...(!emptyStep ? [chunk(3, { story_links: [] })] : []),
        ]);
        callModel.mockRejectedValueOnce(new Error('Temporary history failure'))
            .mockRejectedValueOnce(new Error('Temporary history failure'));
        progressTracker.addError('Earlier extraction failure');
        const result = await runHistory(() => false, { generation_rate_limit_calls: 0 });
        expect(result.history.failedCount).toBe(1);
        expect(result.threadStarts).toMatchObject({ total: emptyStep ? 0 : 1, failedCount: 0 });
        expect(progressTracker.currentOperation).toContain('step 3 of 3');
        progressTracker.complete(false, 'History links: 1 failed');
        expect(errors().style.display).not.toBe('none');
        expect(errors().textContent).toContain('Message 20: Temporary history failure');
        expect(errors().textContent).toContain('Earlier extraction failure');
        expect(progressTracker.stats.errors).toHaveLength(2);

        progressTracker.show('A different run');
        expect(progressTracker.stats.errors).toEqual([]);
        expect(errors().style.display).toBe('none');
        expect(errors().textContent).not.toContain('Temporary history failure');
    });
});