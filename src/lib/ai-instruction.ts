import { MAX_INSTRUCTION } from './gemini';

const KEY = 'note-ai-instruction';
const TONE_KEY = 'note-ai-tone';

/** A ready example the person can fill in and edit. */
export const FEYNMAN_INSTRUCTION = 'Explain like Richard Feynman: plain words, no unexplained jargon. Start with the core idea in one or two sentences, then one picture from everyday life and where that picture breaks, then how it really works. End with one short question I can answer to check that I understood.';

function read(key: string): string {
  try { return (localStorage.getItem(key) || '').slice(0, MAX_INSTRUCTION); } catch { return ''; }
}

function save(key: string, text: string) {
  const value = text.trim().slice(0, MAX_INSTRUCTION);
  try { if (value) localStorage.setItem(key, value); else localStorage.removeItem(key); } catch { /* Ask AI still works without it */ }
}

/** The standing instruction sent with every Explain, saved in this browser. */
export const readAiInstruction = () => read(KEY);
export const saveAiInstruction = (text: string) => save(KEY, text);

/** The voice and tone sent with every Explain and Ask, saved in this browser. */
export const readAiTone = () => read(TONE_KEY);
export const saveAiTone = (text: string) => save(TONE_KEY, text);
