import { guessImageCapabilities } from './provider-adapters.js';

describe('image capability guesses', () => {
  it.each([
    ['google', 'gemini-3.5-flash', true, false],
    ['google', 'gemini-3.1-flash-image', true, true],
    ['google', 'gemini-nano-banana-3', true, true],
    ['google', 'gemini-3.1-flash-tts-preview', false, false],
    ['openai_compatible', 'openai/gpt-oss-120b', false, false],
    ['openai_compatible', 'meta-llama/llama-4-scout-17b-16e-instruct', true, false],
    ['anthropic', 'claude-opus-5-5', true, false],
  ])('%s %s → vision %s, image output %s', (type, id, vision, out) => {
    expect(guessImageCapabilities(type, id)).toEqual({ supportsVision: vision, supportsImageOutput: out });
  });
});
