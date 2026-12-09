/**
 * ============================================================================
 * GENERATION (chat-completions) RATE LIMITER
 * ============================================================================
 * Shared sliding-window throttle for non-embedding LLM calls, each tagged by the
 * label its caller passes:
 *   - 'agent':       Agent Mode's planner, and StoryArc's router, thread pick and
 *                    cut (src/features/eventbase/agentic-retrieval.js)
 *   - 'extraction':  EventBase extraction (src/features/eventbase/eventbase-workflow.js)
 *   - 'story-links': StoryArc's link model (src/features/eventbase/story-arc-links.js)
 *
 * All POST to /api/backends/chat-completions/generate, and their models often
 * share a provider, so they typically hit the SAME provider quota. They therefore
 * draw from ONE shared rate budget here, distinct from the embedding limiter
 * (`dynamicRateLimiter` in src/features/vector-backend/vector-api.js) which
 * throttles the embedding endpoint on its own separate budget.
 *
 * When the budget is spent, calls wait in a queue, and the next free slot goes to
 * the call the reply waits on first: 'agent', then 'extraction', then the
 * background 'story-links' pass. A Regenerate links pass of hundreds of calls so
 * never stands between a reply and its router. Within a priority, calls go out
 * in the order they came. Background calls also leave the window's last slot
 * free, so a router that comes just after a link call doesn't wait a whole
 * interval. A call already sent is never interrupted.
 *
 * Throttled by settings.generation_rate_limit_calls / _interval (0 = disabled,
 * pure passthrough — the default, so existing users see no behavior change).
 * ============================================================================
 */

import { log } from '../../sillytavern/log.js';

/** The order queued calls go out in, by label. A label not listed here goes out with extraction. */
const PRIORITY_BY_LABEL = Object.freeze({ agent: 2, extraction: 1, 'story-links': 0 });
const DEFAULT_PRIORITY = PRIORITY_BY_LABEL.extraction;
/** At or below this, a call is background work, which leaves the window's last slot to the others. */
const BACKGROUND_PRIORITY = 0;
/** Waits this much past the moment a slot frees, as the embedding limiter does. */
const SLOT_BUFFER_MS = 100;

/** The error a call stopped while it waited for a slot rejects with, the same as the embedding limiter's. */
function _stoppedWhileWaiting() {
    return Object.assign(new Error('Stopped by user while waiting for the rate limit'), { name: 'AbortError' });
}

/**
 * One quota, shared by every caller, with a priority queue in front of it. Same call shape as the embedding
 * limiter's DynamicRateLimiter, so callers need no change.
 */
export class GenerationRateLimiter {
    constructor() {
        /** When each call still inside the window went out. */
        this.timestamps = [];
        /** Calls waiting for a slot: highest priority first, in arrival order within a priority. */
        this.queue = [];
        /** The wake-up for the call at the head of the queue, or null when nothing waits. */
        this.timer = null;
    }

    /**
     * Runs fn once the shared quota has a slot for it.
     * @template T
     * @param {() => T|Promise<T>} fn - The call; its own failure is the caller's
     * @param {{rate_limit_calls: number, rate_limit_interval: number}} settings - From generationRateLimitSettings
     * @param {string} [label] - 'agent', 'extraction' or 'story-links': picks the call's place in the queue, and tags
     *   the "rate limit reached" log
     * @param {AbortSignal|null} [abortSignal] - A stop: it takes a waiting call out of the queue at once, with an
     *   AbortError, and a stopped call takes no place in the window
     * @returns {Promise<T>} What fn answers
     */
    async execute(fn, settings, label = '', abortSignal = null) {
        // Disabled throttling stays a pure passthrough, as before.
        if (!(settings.rate_limit_calls > 0)) return await fn();
        if (abortSignal?.aborted) throw _stoppedWhileWaiting();

        return await new Promise((resolve, reject) => {
            const request = {
                fn,
                settings,
                label,
                priority: PRIORITY_BY_LABEL[label] ?? DEFAULT_PRIORITY,
                resolve,
                reject,
                abortSignal,
                onAbort: null,
            };
            if (abortSignal) {
                request.onAbort = () => this._dropStopped(request);
                abortSignal.addEventListener('abort', request.onAbort, { once: true });
            }
            const firstLower = this.queue.findIndex(waiting => waiting.priority < request.priority);
            this.queue.splice(firstLower < 0 ? this.queue.length : firstLower, 0, request);
            this._drain();
        });
    }

    /** Sends every call at the head of the queue that has a slot, then sets a wake-up for the next one. */
    _drain() {
        // A call that arrives can overtake the one the wake-up was for, so the wake-up is set again each time.
        clearTimeout(this.timer);
        this.timer = null;
        while (this.queue.length) {
            const request = this.queue[0];
            const maxCalls = request.settings.rate_limit_calls || 0;
            if (maxCalls > 0) {
                const now = Date.now();
                const intervalMs = (request.settings.rate_limit_interval || 60) * 1000;
                this.timestamps = this.timestamps.filter(t => now - t < intervalMs);
                const usable = request.priority <= BACKGROUND_PRIORITY && maxCalls > 1 ? maxCalls - 1 : maxCalls;
                if (this.timestamps.length >= usable) {
                    // The slot frees when the call that put the window at its limit leaves it.
                    const waitMs = this.timestamps[this.timestamps.length - usable] + intervalMs - now + SLOT_BUFFER_MS;
                    log.verbose(`VectFox: Rate limit reached${request.label ? ` [${request.label}]` : ''}. Waiting ${Math.round(waitMs / 1000)}s...`);
                    this.timer = setTimeout(() => this._drain(), waitMs);
                    return;
                }
                this.timestamps.push(now);
            }
            this.queue.shift();
            this._send(request);
        }
    }

    /** Sends one call without waiting for its answer, so a slow reply never holds up the queue. */
    _send(request) {
        request.abortSignal?.removeEventListener('abort', request.onAbort);
        try {
            Promise.resolve(request.fn()).then(request.resolve, request.reject);
        } catch (error) {
            request.reject(error);
        }
    }

    /** Takes a stopped call out of the queue, before it was sent. */
    _dropStopped(request) {
        const at = this.queue.indexOf(request);
        if (at < 0) return;
        this.queue.splice(at, 1);
        request.reject(_stoppedWhileWaiting());
        this._drain();
    }
}

/** Single shared instance — one sliding window across every generation caller. */
export const generationRateLimiter = new GenerationRateLimiter();

/**
 * Map VectFox's `generation_*` keys onto the generic keys the limiter reads, so
 * the limiter class stays unaware of our setting names.
 * @param {object} settings - VectFox settings
 * @returns {{rate_limit_calls: number, rate_limit_interval: number}}
 */
export function generationRateLimitSettings(settings) {
    return {
        rate_limit_calls: settings?.generation_rate_limit_calls || 0,
        rate_limit_interval: settings?.generation_rate_limit_interval || 60,
    };
}
