/** Ask reuses the configured Core chat model and shared generation rate gate. */
import { postChatCompletion, resolveModelParameterStyle } from './llm-provider-call.js';
import { generationRateLimiter, generationRateLimitSettings } from './generation-rate-limiter.js';
import { StoryResearchError } from './story-research.js';
import { log } from './log.js';

export async function completeStoryAnswer(prompt, settings, signal) {
    const provider = String(settings.chat_provider || 'openrouter').toLowerCase();
    if (!['openrouter', 'vllm'].includes(provider) || !settings.chat_model?.trim()) throw new Error('Configure a Core chat provider and model before asking');
    signal?.throwIfAborted();
    let result;
    try {
        result = await generationRateLimiter.execute(() => {
            signal?.throwIfAborted();
            log.domain('raw_llm', 'trace', '[Ask the Story] Dispatched prompt (includes exact research evidence):', prompt);
            return postChatCompletion({ messages: [{ role: 'user', content: prompt }], model: settings.chat_model.trim(), provider,
                vllmUrl: settings.chat_vllm_url || '', maxTokens: 2048, temperature: 0.2,
                timeoutMs: Math.min(120000, Math.max(1000, Number(settings.eventbase_timeout_ms) || 60000)),
                responseFormat: { type: 'json_object' },
                contextLabel: 'Ask the Story', signal, ...resolveModelParameterStyle(settings) });
        }, generationRateLimitSettings(settings), 'ask-story', { signal });
    } catch (error) {
        signal?.throwIfAborted();
        log.domain('raw_llm', 'trace', '[Ask the Story] Completion failed:', {
            message: error.message, finishReason: error.finishReason ?? null, kind: error.kind ?? null,
        });
        if (['length', 'max_tokens'].includes(error.finishReason)) throw new StoryResearchError('output_truncation', error.message, error);
        throw error;
    }
    signal?.throwIfAborted();
    log.domain('raw_llm', 'trace', '[Ask the Story] Raw returned answer (before validation):',
        result.data?.choices?.[0]?.message?.content ?? result.content);
    log.domain('raw_llm', 'trace', '[Ask the Story] Completion finish reason:', result.finishReason ?? null);
    if (['length', 'max_tokens'].includes(result.finishReason)) throw new StoryResearchError('output_truncation', 'Answer was truncated at the 2048-token output limit; no answer accepted. Try a narrower question.');
    return result.content;
}