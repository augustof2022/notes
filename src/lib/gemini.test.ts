import { beforeEach, expect, it, vi } from 'vitest';
import { askGemini, MAX_INSTRUCTION, geminiBody, GeminiError, googleAiModeUrl, forgetRoutes, forgetThinking, mergeStreamChunks, routeOrder, sseChunks, systemText, thinkingConfig, verifyGeminiKey } from './gemini';

// Routes that failed rest between questions; each test starts fresh.
beforeEach(() => forgetRoutes());

const reply = (status: number, body: object) => Promise.resolve(new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } }));
const answer = { candidates: [{ content: { parts: [{ text: 'A **heat pump**.' }] }, groundingMetadata: { groundingChunks: [{ web: { uri: 'https://example.com/a', title: 'Example' } }, { web: { uri: 'https://example.com/a', title: 'Dup' } }, { web: { uri: 'javascript:alert(1)', title: 'Bad' } }] } }] };
const request = { question: 'What is this?', context: ['Aircon splittype'], images: [{ mimeType: 'image/png', data: 'AAAA' }] };

it('sends the key in a header, the notes and pictures as parts, and asks with Google Search', async () => {
  const fetcher = vi.fn(() => reply(200, answer)) as unknown as typeof fetch;
  const result = await askGemini('KEY123', request, { fetcher });
  const [url, init] = (fetcher as unknown as ReturnType<typeof vi.fn>).mock.calls[0];
  expect(url).not.toContain('KEY123');
  expect(init.headers['x-goog-api-key']).toBe('KEY123');
  expect(JSON.parse(init.body).tools).toEqual([{ google_search: {} }]);
  expect(result).toEqual({ text: 'A **heat pump**.', sources: [{ title: 'Example', url: 'https://example.com/a' }], searched: true, model: 'gemini-flash-latest' });
  expect(geminiBody(request, false).contents[0].parts).toEqual([{ inline_data: { mime_type: 'image/png', data: 'AAAA' } }, { text: 'Context:\nAircon splittype' }, { text: 'What is this?' }]);
});

it('still answers without search when the search allowance is used up', async () => {
  const fetcher = vi.fn().mockReturnValueOnce(reply(429, { error: { message: 'quota' } })).mockReturnValueOnce(reply(200, answer)) as unknown as typeof fetch;
  const result = await askGemini('KEY', request, { fetcher });
  expect(result.searched).toBe(false);
});

const noFree = { error: { code: 429, message: 'You exceeded your current quota. Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_requests, limit: 0, model: gemini-3-flash', details: [{ '@type': 'type.googleapis.com/google.rpc.QuotaFailure', violations: [{ quotaId: 'GenerateRequestsPerDayPerProjectPerModel-FreeTier' }] }] } };

it('falls through to a model that has a free allowance for this key', async () => {
  const fetcher = vi.fn((url: string) => url.includes('/gemini-flash-latest:') ? reply(429, noFree) : reply(200, answer)) as unknown as typeof fetch;
  const result = await askGemini('KEY', request, { fetcher });
  expect(result).toMatchObject({ model: 'gemini-3.8-flash', searched: true });
});

it('asks current 3.x Flash models, never the retiring 2.x ones', async () => {
  const { GEMINI_MODELS } = await import('./gemini');
  expect(GEMINI_MODELS).toEqual(['gemini-flash-latest', 'gemini-3.8-flash', 'gemini-flash-lite-latest', 'gemini-3.5-flash-lite']);
  expect(GEMINI_MODELS.some(model => /gemini-[12]\./.test(model))).toBe(false);
  expect(thinkingConfig('gemini-3.8-flash', true)).toEqual({ thinkingLevel: 'minimal' });
  expect(thinkingConfig('gemini-3.5-flash-lite', false)).toEqual({ thinkingLevel: 'low' });
});

it('tells per-minute limits, daily limits, and no free allowance apart, keeping Google’s message', async () => {
  const minute = { error: { message: 'Quota exceeded for metric: requests per minute', details: [{ '@type': 'type.googleapis.com/google.rpc.QuotaFailure', violations: [{ quotaId: 'GenerateRequestsPerMinutePerProjectPerModel-FreeTier' }] }, { '@type': 'type.googleapis.com/google.rpc.RetryInfo', retryDelay: '37s' }] } };
  const daily = { error: { message: 'Quota exceeded', details: [{ '@type': 'type.googleapis.com/google.rpc.QuotaFailure', violations: [{ quotaId: 'GenerateRequestsPerDayPerProjectPerModel-FreeTier' }] }] } };
  const always = (body: object) => vi.fn(() => reply(429, body)) as unknown as typeof fetch;
  await expect(askGemini('KEY', request, { fetcher: always(minute) })).rejects.toMatchObject({ quota: 'minute', retrySeconds: 37, message: expect.stringContaining('37 seconds') });
  await expect(askGemini('KEY', request, { fetcher: always(daily) })).rejects.toMatchObject({ quota: 'day' });
  await expect(askGemini('KEY', request, { fetcher: always(noFree) })).rejects.toMatchObject({ quota: 'none', detail: expect.stringContaining('limit: 0') });
});

it('explains a rejected key and an exhausted allowance', async () => {
  const bad = vi.fn(() => reply(400, { error: { message: 'API key not valid. Please pass a valid API key.' } })) as unknown as typeof fetch;
  await expect(askGemini('KEY', request, { fetcher: bad })).rejects.toMatchObject({ kind: 'key' });
  const empty = vi.fn(() => reply(429, { error: { message: 'quota' } })) as unknown as typeof fetch;
  await expect(askGemini('KEY', request, { fetcher: empty })).rejects.toBeInstanceOf(GeminiError);
  await expect(askGemini('KEY', request, { fetcher: empty })).rejects.toMatchObject({ kind: 'quota' });
});

it('builds a Google AI Mode link for the free fallback', () => {
  expect(googleAiModeUrl('what is R32?')).toBe('https://www.google.com/search?udm=50&q=what%20is%20R32%3F');
});

it('checks a key with Google before it is saved', async () => {
  await expect(verifyGeminiKey('KEY', vi.fn(() => reply(200, { models: [] })) as unknown as typeof fetch)).resolves.toBe('ok');
  await expect(verifyGeminiKey('KEY', vi.fn(() => reply(400, { error: { message: 'API key not valid.' } })) as unknown as typeof fetch)).rejects.toMatchObject({ kind: 'key' });
  await expect(verifyGeminiKey('KEY', vi.fn(() => Promise.reject(new TypeError('offline'))) as unknown as typeof fetch)).resolves.toBe('offline');
});

const sse = (chunks: object[]) => Promise.resolve(new Response(chunks.map(chunk => `data: ${JSON.stringify(chunk)}\r\n\r\n`).join(''), { status: 200, headers: { 'content-type': 'text/event-stream' } }));

it('streams the answer as it is written and skips thought parts', async () => {
  const fetcher = vi.fn(() => sse([
    { candidates: [{ content: { parts: [{ text: 'hidden plan', thought: true }, { text: 'A [[heat' }] } }] },
    { candidates: [{ content: { parts: [{ text: ' pump]] moves heat.' }] }, finishReason: 'STOP', groundingMetadata: { groundingChunks: [{ web: { uri: 'https://example.com/s', title: 'S' } }] } }] },
  ])) as unknown as typeof fetch;
  const seen: string[] = [];
  const result = await askGemini('KEY', request, { fetcher, onText: text => seen.push(text) });
  const [url] = (fetcher as unknown as ReturnType<typeof vi.fn>).mock.calls[0];
  expect(url).toContain(':streamGenerateContent?alt=sse');
  expect(seen.at(-1)).toBe('A [[heat pump]] moves heat.');
  expect(result).toMatchObject({ text: 'A [[heat pump]] moves heat.', sources: [{ title: 'S', url: 'https://example.com/s' }], searched: true });
});

it('keeps an unfinished stream line until the rest arrives', () => {
  const first = sseChunks('data: {"a":1}\ndata: {"b"');
  expect(first).toEqual({ chunks: [{ a: 1 }], rest: 'data: {"b"' });
  expect(sseChunks(`${first.rest}:2}\n`).chunks).toEqual([{ b: 2 }]);
  expect(mergeStreamChunks([{ promptFeedback: { blockReason: 'SAFETY' } }]).promptFeedback).toEqual({ blockReason: 'SAFETY' });
});

it('turns thinking down: off or minimal for terms, low otherwise, untouched where it is already off', () => {
  expect(thinkingConfig('gemini-2.5-flash', true)).toEqual({ thinkingBudget: 0 });
  expect(thinkingConfig('gemini-2.5-flash', false)).toBeUndefined();
  expect(thinkingConfig('gemini-2.5-flash-lite', true)).toBeUndefined();
  expect(thinkingConfig('gemini-flash-latest', true)).toEqual({ thinkingLevel: 'minimal' });
  expect(thinkingConfig('gemini-flash-latest', false)).toEqual({ thinkingLevel: 'low' });
  // Explain and Ask both ask for the fastest setting first.
  expect(geminiBody(request, false, 'gemini-flash-latest').generationConfig).toEqual({ thinkingConfig: { thinkingLevel: 'minimal' } });
  expect(geminiBody({ ...request, mode: 'explain' }, false, 'gemini-flash-latest').generationConfig).toEqual({ thinkingConfig: { thinkingLevel: 'minimal' } });
  expect(geminiBody(request, false, 'gemini-flash-latest', 2).generationConfig).toBeUndefined();
  expect(thinkingConfig('gemini-2.5-pro', true)).toBeUndefined();
});

it('steps down the thinking setting when a model rejects it, and remembers what worked', async () => {
  forgetThinking();
  const fetcher = vi.fn((_url: string, init: RequestInit) => JSON.parse(String(init.body)).generationConfig
    ? reply(400, { error: { message: 'Thinking level is not supported for this model.' } }) : reply(200, answer)) as unknown as typeof fetch;
  const result = await askGemini('KEY', request, { fetcher });
  expect(result).toMatchObject({ model: 'gemini-flash-latest', searched: true });
  const calls = (fetcher as unknown as ReturnType<typeof vi.fn>).mock.calls.length;
  await askGemini('KEY', request, { fetcher });
  expect((fetcher as unknown as ReturnType<typeof vi.fn>).mock.calls.length).toBe(calls + 1);
  forgetThinking();
});

it('turns a mid-stream error into a clear failure instead of a cut-off note', async () => {
  const fetcher = vi.fn(() => sse([{ candidates: [{ content: { parts: [{ text: 'Half' }] } }] }, { error: { code: 429, message: 'Resource exhausted. PerMinute' } }])) as unknown as typeof fetch;
  await expect(askGemini('KEY', request, { fetcher, models: ['gemini-2.5-flash'], onText: () => undefined })).rejects.toMatchObject({ kind: 'quota', quota: 'minute' });
});

it('explains selected words without search, with the person’s instruction first and in charge', async () => {
  const fetcher = vi.fn(() => reply(200, answer)) as unknown as typeof fetch;
  await askGemini('KEY', { ...request, mode: 'explain', instruction: 'Answer in exactly 3 bullet points.' }, { fetcher });
  const body = JSON.parse((fetcher as unknown as ReturnType<typeof vi.fn>).mock.calls[0][1].body);
  expect(body.tools).toBeUndefined();
  const system: string = body.systemInstruction.parts[0].text;
  expect(system.startsWith('The person\'s own instruction for HOW to answer')).toBe(true);
  expect(system.indexOf('Answer in exactly 3 bullet points.')).toBeLessThan(system.indexOf('Defaults'));
  expect(system).toContain('never changes WHAT to answer');
  expect(system).toContain('Memory hook (made up):');
  expect(system).not.toContain('[[');
  const picture = systemText({ picture: true });
  expect(picture).toContain('picture or drawing');
  expect(picture).not.toContain('Origin:');
  expect(systemText({}).startsWith('You answer questions')).toBe(true);
  const objects = systemText({ objects: true });
  expect(objects).toContain('how they relate to each other');
  expect(objects).not.toContain('Origin:');
  expect(systemText({ instruction: 'x'.repeat(MAX_INSTRUCTION + 5000) }).length).toBeLessThan(MAX_INSTRUCTION + 5000);
  expect(systemText({ instruction: `${'x'.repeat(2500)}END` })).toContain('END');
});

it('sends Ask clean when no tone is saved: no system instruction, only the context, what was selected, and the prompt as typed', async () => {
  const fetcher = vi.fn(() => reply(200, answer)) as unknown as typeof fetch;
  await askGemini('KEY', { question: 'Who uses it?', context: ['A note about 4Ps'], images: [], mode: 'ask', focus: 'PMT', instruction: 'Explain like Feynman.' }, { fetcher });
  const body = JSON.parse((fetcher as unknown as ReturnType<typeof vi.fn>).mock.calls[0][1].body);
  expect(body.systemInstruction).toBeUndefined();
  expect(body.contents[0].parts).toEqual([{ text: 'Context:\nA note about 4Ps' }, { text: 'Selected:\nPMT' }, { text: 'Who uses it?' }]);
  expect(JSON.stringify(body)).not.toContain('Feynman');
  expect(body.tools).toEqual([{ google_search: {} }]);
});

it('sends the voice and tone with Ask as its only system text, and with Explain after the instruction', async () => {
  const fetcher = vi.fn(() => reply(200, answer)) as unknown as typeof fetch;
  const calls = (fetcher as unknown as ReturnType<typeof vi.fn>).mock.calls;
  await askGemini('KEY', { question: 'Who uses it?', context: ['A note about 4Ps'], images: [], mode: 'ask', focus: 'PMT', instruction: 'Explain like Feynman.', tone: '{Taglish, calm, natin}' }, { fetcher });
  const ask = JSON.parse(calls[0][1].body);
  const askSystem: string = ask.systemInstruction.parts[0].text;
  expect(askSystem.startsWith("The person's own voice and tone.")).toBe(true);
  expect(askSystem).toContain('{Taglish, calm, natin}');
  expect(askSystem).toContain('never WHAT it says');
  expect(askSystem).not.toContain('Feynman');
  expect(askSystem).not.toContain('Defaults');
  expect(ask.contents[0].parts).toEqual([{ text: 'Context:\nA note about 4Ps' }, { text: 'Selected:\nPMT' }, { text: 'Who uses it?' }]);
  await askGemini('KEY', { ...request, mode: 'explain', instruction: 'Explain like Feynman.', tone: '{Taglish, calm, natin}' }, { fetcher });
  const explain: string = JSON.parse(calls[1][1].body).systemInstruction.parts[0].text;
  expect(explain.indexOf('Explain like Feynman.')).toBeLessThan(explain.indexOf('{Taglish, calm, natin}'));
  expect(explain.indexOf('{Taglish, calm, natin}')).toBeLessThan(explain.indexOf('Defaults'));
  expect(systemText({ tone: '   ' })).not.toContain('voice and tone');
});

it('remembers a route that hit its limit, so the next question goes straight to one that answers', async () => {
  let clock = 1000;
  const perMinute = { error: { code: 429, message: 'Quota exceeded. PerMinute', details: [{ '@type': 'type.googleapis.com/google.rpc.RetryInfo', retryDelay: '30s' }] } };
  const fetcher = vi.fn((url: string) => url.includes('/gemini-flash-latest:') ? reply(429, perMinute) : reply(200, answer)) as unknown as typeof fetch;
  const calls = () => (fetcher as unknown as ReturnType<typeof vi.fn>).mock.calls.length;
  expect(await askGemini('KEY', request, { fetcher, now: () => clock })).toMatchObject({ model: 'gemini-3.8-flash', searched: true });
  expect(calls()).toBe(3);
  await askGemini('KEY', request, { fetcher, now: () => clock });
  expect(calls()).toBe(4);
  // After the wait Google asked for, the first model gets its turn again (behind the last one that answered).
  clock += 31_000;
  expect(routeOrder(['gemini-flash-latest', 'gemini-3.8-flash'], [true, false], clock)[0]).toEqual(['gemini-3.8-flash', true]);
  expect(routeOrder(['gemini-flash-latest', 'gemini-3.8-flash'], [true, false], clock)).toHaveLength(4);
});

it('moves to the next model when one sends no words in time', async () => {
  const fetcher = vi.fn((url: string, init: RequestInit) => url.includes('/gemini-flash-latest:')
    ? new Promise<Response>((_resolve, reject) => init.signal?.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' }))))
    : reply(200, answer)) as unknown as typeof fetch;
  const result = await askGemini('KEY', { ...request, mode: 'explain' }, { fetcher, firstByteMs: 20 });
  expect(result.model).toBe('gemini-3.8-flash');
});

it('still stops at once when the person cancels', async () => {
  const controller = new AbortController();
  const fetcher = vi.fn((_url: string, init: RequestInit) => new Promise<Response>((_resolve, reject) => init.signal?.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' }))))) as unknown as typeof fetch;
  const asking = askGemini('KEY', request, { fetcher, signal: controller.signal, firstByteMs: 10_000 });
  controller.abort();
  await expect(asking).rejects.toMatchObject({ name: 'AbortError' });
  expect((fetcher as unknown as ReturnType<typeof vi.fn>).mock.calls.length).toBe(1);
});

it('waits as long as it takes once a try was too slow, so a slow network still gets an answer', async () => {
  const hang = (init: RequestInit) => new Promise<Response>((_resolve, reject) => init.signal?.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' }))));
  const later = () => new Promise<Response>(resolve => setTimeout(() => resolve(new Response(JSON.stringify(answer), { status: 200 })), 60));
  const fetcher = vi.fn((url: string, init: RequestInit) => url.includes('/gemini-flash-latest:') ? hang(init) : later()) as unknown as typeof fetch;
  const result = await askGemini('KEY', { ...request, mode: 'explain' }, { fetcher, firstByteMs: 20 });
  expect(result.model).toBe('gemini-3.8-flash');
});
