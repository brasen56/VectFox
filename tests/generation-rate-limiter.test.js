/**
 * The generation rate limiter (src/features/eventbase/generation-rate-limiter.js): one quota shared by Agent Mode's
 * planner and StoryArc's calls ('agent'), extraction ('extraction') and StoryArc's link model ('story-links'), with a
 * priority queue in front of it. A spent quota sends the next free slot to 'agent' first, then 'extraction', then
 * 'story-links', in arrival order within each; background link calls leave the window's last slot free; a stop takes a
 * waiting call out at once with an AbortError, uncharged; a call already sent is never waited on or interrupted.
 *
 * Isolation: the limiter itself is real, on fake timers; only the log is stubbed.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../src/sillytavern/log.js', () => ({
    log: new Proxy({}, { get: () => () => {} }),
}));

const { GenerationRateLimiter, generationRateLimitSettings } = await import('../src/features/eventbase/generation-rate-limiter.js');

/** 1 call a second, so the second call waits. */
const ONE_A_SECOND = { rate_limit_calls: 1, rate_limit_interval: 1 };

afterEach(() => vi.useRealTimers());

describe('GenerationRateLimiter — the order calls go out in', () => {
    it('sends a waiting router call before link calls that queued first, within the one quota', async () => {
        vi.useFakeTimers();
        const limiter = new GenerationRateLimiter();
        const calls = [];
        const run = label => limiter.execute(() => { calls.push([label, Date.now()]); return label; }, ONE_A_SECOND, label);
        await run('extraction');
        const firstLink = run('story-links');
        const secondLink = run('story-links');
        const router = run('agent');
        expect(calls.map(([label]) => label)).toEqual(['extraction']);

        await vi.advanceTimersByTimeAsync(1100);
        expect(await router).toBe('agent');
        expect(calls.map(([label]) => label)).toEqual(['extraction', 'agent']);

        await vi.runAllTimersAsync();
        await Promise.all([firstLink, secondLink]);
        expect(calls.map(([label]) => label)).toEqual(['extraction', 'agent', 'story-links', 'story-links']);
        for (let i = 1; i < calls.length; i++) expect(calls[i][1] - calls[i - 1][1]).toBeGreaterThanOrEqual(1000);
    });

    it('keeps arrival order within a priority, and puts extraction above link calls', async () => {
        vi.useFakeTimers();
        const limiter = new GenerationRateLimiter();
        const calls = [];
        const run = (name, label) => limiter.execute(() => calls.push(name), ONE_A_SECOND, label);
        await run('seed', 'extraction');
        const pending = [
            run('link1', 'story-links'), run('extract1', 'extraction'), run('agent1', 'agent'),
            run('link2', 'story-links'), run('agent2', 'agent'), run('extract2', 'extraction'),
        ];
        await vi.runAllTimersAsync();
        await Promise.all(pending);
        expect(calls).toEqual(['seed', 'agent1', 'agent2', 'extract1', 'extract2', 'link1', 'link2']);
    });

    it('sends a call with a label it does not know along with extraction', async () => {
        vi.useFakeTimers();
        const limiter = new GenerationRateLimiter();
        const calls = [];
        const run = (name, label) => limiter.execute(() => calls.push(name), ONE_A_SECOND, label);
        await run('seed', 'extraction');
        const pending = [run('link', 'story-links'), run('other', ''), run('extract', 'extraction')];
        await vi.runAllTimersAsync();
        await Promise.all(pending);
        expect(calls).toEqual(['seed', 'other', 'extract', 'link']);
    });

    it('leaves the window\'s last slot free from link calls', async () => {
        vi.useFakeTimers();
        const limiter = new GenerationRateLimiter();
        const twoASecond = { rate_limit_calls: 2, rate_limit_interval: 1 };
        const calls = [];
        const run = label => limiter.execute(() => calls.push([label, Date.now()]), twoASecond, label);
        await run('extraction');
        const link = run('story-links');
        expect(calls.map(([label]) => label)).toEqual(['extraction']);

        await run('agent');
        expect(calls.map(([label]) => label)).toEqual(['extraction', 'agent']);

        await vi.runAllTimersAsync();
        await link;
        expect(calls.map(([label]) => label)).toEqual(['extraction', 'agent', 'story-links']);
        expect(calls[2][1]).toBeGreaterThanOrEqual(1000);

        // With a quota of 1, a link call still gets the only slot.
        const solo = new GenerationRateLimiter();
        expect(await solo.execute(() => 'link', ONE_A_SECOND, 'story-links')).toBe('link');
    });
});

describe('GenerationRateLimiter — a stop', () => {
    it('takes a waiting call out at once, uncharged, without holding up the calls behind it', async () => {
        vi.useFakeTimers();
        const limiter = new GenerationRateLimiter();
        const oneAMinute = { rate_limit_calls: 1, rate_limit_interval: 60 };
        await limiter.execute(() => 'seed', oneAMinute);
        const timestamps = [...limiter.timestamps];
        const stop = new AbortController();
        const stopped = vi.fn();
        const outcome = expect(limiter.execute(stopped, oneAMinute, 'extraction', stop.signal))
            .rejects.toMatchObject({ name: 'AbortError', message: 'Stopped by user while waiting for the rate limit' });
        const next = limiter.execute(() => 'next', oneAMinute, 'extraction');

        stop.abort('user-stop');
        await outcome;
        expect(limiter.queue).toHaveLength(1);
        expect(limiter.timestamps).toEqual(timestamps);

        await vi.runAllTimersAsync();
        expect(await next).toBe('next');
        expect(stopped).not.toHaveBeenCalled();
        expect(limiter.timer).toBeNull();
    });

    it('refuses a call already stopped, and clears the wake-up once the queue is empty', async () => {
        vi.useFakeTimers();
        const limiter = new GenerationRateLimiter();
        const fn = vi.fn();
        const stopped = new AbortController();
        stopped.abort();
        await expect(limiter.execute(fn, ONE_A_SECOND, 'agent', stopped.signal)).rejects.toMatchObject({ name: 'AbortError' });

        await limiter.execute(() => 'seed', ONE_A_SECOND);
        const waiting = new AbortController();
        const outcome = expect(limiter.execute(fn, ONE_A_SECOND, 'agent', waiting.signal)).rejects.toMatchObject({ name: 'AbortError' });
        waiting.abort();
        await outcome;
        expect(limiter.queue).toEqual([]);
        expect(limiter.timer).toBeNull();
        expect(fn).not.toHaveBeenCalled();
    });

    it('does nothing to a call already sent', async () => {
        vi.useFakeTimers();
        const limiter = new GenerationRateLimiter();
        const stop = new AbortController();
        let finish;
        const sent = limiter.execute(() => new Promise(resolve => { finish = resolve; }), ONE_A_SECOND, 'extraction', stop.signal);
        stop.abort();
        finish('answer');
        expect(await sent).toBe('answer');
    });
});

describe('GenerationRateLimiter — sent calls', () => {
    it('never waits for a sent call\'s answer before sending the next', async () => {
        vi.useFakeTimers();
        const limiter = new GenerationRateLimiter();
        let finish;
        const link = limiter.execute(() => new Promise(resolve => { finish = resolve; }), ONE_A_SECOND, 'story-links');
        const fn = vi.fn(() => 'plan');
        const router = limiter.execute(fn, ONE_A_SECOND, 'agent');
        expect(fn).not.toHaveBeenCalled();

        await vi.advanceTimersByTimeAsync(1100);
        expect(await router).toBe('plan');
        finish('links');
        expect(await link).toBe('links');
    });

    it('charges a failed call, and still sends the ones behind it', async () => {
        vi.useFakeTimers();
        const limiter = new GenerationRateLimiter();
        await expect(limiter.execute(() => { throw new Error('sync'); }, ONE_A_SECOND, 'agent')).rejects.toThrow('sync');
        const failed = limiter.execute(() => Promise.reject(new Error('async')), ONE_A_SECOND, 'agent');
        const outcome = expect(failed).rejects.toThrow('async');
        const next = limiter.execute(() => 'ok', ONE_A_SECOND, 'story-links');

        await vi.runAllTimersAsync();
        await outcome;
        expect(await next).toBe('ok');
        expect(limiter.queue).toEqual([]);
        expect(limiter.timer).toBeNull();
    });
});

describe('GenerationRateLimiter — disabled', () => {
    it('is a pure passthrough at 0, even for a call already stopped, and a queued call reads its own settings', async () => {
        vi.useFakeTimers();
        const limiter = new GenerationRateLimiter();
        const stopped = new AbortController();
        stopped.abort();
        expect(await limiter.execute(() => 'free', generationRateLimitSettings({}), 'agent', stopped.signal)).toBe('free');

        const settings = generationRateLimitSettings({ generation_rate_limit_calls: 1, generation_rate_limit_interval: 1 });
        await limiter.execute(() => 'seed', settings, 'extraction');
        const fn = vi.fn(() => 'link');
        const pending = limiter.execute(fn, settings, 'story-links');
        settings.rate_limit_calls = 0;
        expect(await limiter.execute(() => 'router', settings, 'agent')).toBe('router');

        await vi.runAllTimersAsync();
        expect(await pending).toBe('link');
        expect(fn).toHaveBeenCalledTimes(1);
        expect(limiter.timer).toBeNull();
    });
});
