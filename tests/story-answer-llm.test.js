import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
const extension_settings = vi.hoisted(() => ({ vectfox: {} }));
vi.mock('../../../../extensions.js', () => ({ extension_settings }));
vi.mock('../core/llm-provider-call.js', () => ({ postChatCompletion: vi.fn(),
    resolveModelParameterStyle: () => ({ sendTemperature: false, tokenLimitParameter: 'max_completion_tokens' }) }));
vi.mock('../core/generation-rate-limiter.js', () => ({ generationRateLimiter: { execute: vi.fn() },
    generationRateLimitSettings: () => ({ rate_limit_calls: 3 }) }));
import { postChatCompletion } from '../core/llm-provider-call.js';
import { generationRateLimiter } from '../core/generation-rate-limiter.js';
import { completeStoryAnswer } from '../core/story-answer-llm.js';

const settings = { chat_provider: 'openrouter', chat_model: 'model' };
beforeEach(() => {
    extension_settings.vectfox = { debug_verbosity: 'off', debug_domain: { raw_llm: false } };
    vi.clearAllMocks();
    generationRateLimiter.execute.mockImplementation(async work => work());
    postChatCompletion.mockResolvedValue({ content: '{}', finishReason: 'stop' });
});
afterEach(() => vi.restoreAllMocks());
describe('Ask answer provider', () => {
    it.each([false, true])('gates full prompt and untrimmed pre-validation reply behind raw_llm (%s)', async enabled => {
        extension_settings.vectfox.debug_domain.raw_llm = enabled;
        const consoleLog = vi.spyOn(console, 'log').mockImplementation(() => {});
        const raw = '  not JSON at all  ';
        postChatCompletion.mockResolvedValueOnce({ content: raw.trim(), finishReason: 'stop',
            data: { choices: [{ message: { content: raw } }] } });
        const prompt = 'Research data: {"evidence":[{"summary":"private story"}]}';
        await completeStoryAnswer(prompt, settings);
        if (!enabled) expect(consoleLog).not.toHaveBeenCalled();
        else {
            expect(consoleLog).toHaveBeenCalledWith(expect.stringContaining('Dispatched prompt'), prompt);
            expect(consoleLog).toHaveBeenCalledWith(expect.stringContaining('before validation'), raw);
            expect(consoleLog).toHaveBeenCalledWith(expect.stringContaining('finish reason'), 'stop');
        }
    });
    it.each(['length', 'max_tokens'])('logs truncated raw answers before rejecting (%s)', async finishReason => {
        extension_settings.vectfox.debug_domain.raw_llm = true;
        const consoleLog = vi.spyOn(console, 'log').mockImplementation(() => {});
        postChatCompletion.mockResolvedValueOnce({ content: '{"claims":', finishReason });
        await expect(completeStoryAnswer('q', settings)).rejects.toMatchObject({ stage: 'output_truncation' });
        expect(consoleLog).toHaveBeenCalledWith(expect.stringContaining('before validation'), '{"claims":');
        expect(consoleLog).toHaveBeenCalledWith(expect.stringContaining('finish reason'), finishReason);
    });
    it('uses the configured provider, shared rate gate, output cap and signal exactly once', async () => {
        const controller = new AbortController();
        expect(await completeStoryAnswer('question', settings, controller.signal)).toBe('{}');
        expect(generationRateLimiter.execute).toHaveBeenCalledWith(expect.any(Function), { rate_limit_calls: 3 }, 'ask-story', { signal: controller.signal });
        expect(postChatCompletion).toHaveBeenCalledWith(expect.objectContaining({ model: 'model', provider: 'openrouter',
            maxTokens: 2048, responseFormat: { type: 'json_object' }, signal: controller.signal, tokenLimitParameter: 'max_completion_tokens' }));
        expect(postChatCompletion).toHaveBeenCalledTimes(1);
    });
    it('does not send a queued request if cancelled before dispatch', async () => {
        const controller = new AbortController();
        generationRateLimiter.execute.mockImplementation(async work => { controller.abort(); return work(); });
        await expect(completeStoryAnswer('question', settings, controller.signal)).rejects.toThrow();
        expect(postChatCompletion).not.toHaveBeenCalled();
    });
    it('rejects truncation and failures without retries', async () => {
        postChatCompletion.mockResolvedValueOnce({ content: '{}', finishReason: 'length' });
        await expect(completeStoryAnswer('question', settings)).rejects.toMatchObject({ stage: 'output_truncation', message: expect.stringContaining('truncated') });
        expect(postChatCompletion).toHaveBeenCalledTimes(1);
        postChatCompletion.mockRejectedValueOnce(new Error('provider failure'));
        await expect(completeStoryAnswer('question', settings)).rejects.toThrow('provider failure');
        expect(postChatCompletion).toHaveBeenCalledTimes(2);
    });
    it('requires a supported provider and configured model', async () => {
        await expect(completeStoryAnswer('q', {})).rejects.toThrow('Configure');
        await expect(completeStoryAnswer('q', { ...settings, chat_provider: 'unknown' })).rejects.toThrow('Configure');
        expect(generationRateLimiter.execute).not.toHaveBeenCalled();
    });
    it('labels a token-exhausted empty completion as output truncation', async () => {
        postChatCompletion.mockRejectedValue(Object.assign(new Error('Token budget exhausted'), { kind: 'model_config', finishReason: 'length' }));
        await expect(completeStoryAnswer('q', settings)).rejects.toMatchObject({ stage: 'output_truncation' });
    });
    it('requests JSON for the custom/vLLM provider too', async () => {
        await completeStoryAnswer('q', { ...settings, chat_provider: 'vllm', chat_vllm_url: 'http://localhost:8000' });
        expect(postChatCompletion).toHaveBeenCalledWith(expect.objectContaining({ provider: 'vllm', responseFormat: { type: 'json_object' } }));
    });
});