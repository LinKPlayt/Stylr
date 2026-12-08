// POST /api/quotes → fresh on-screen quote ideas from Cloudflare Workers AI (free tier).
import { clean, extractJson, guard, json, readJson, runModels } from '../../lib/ai.js';

const VIBES = {
  funny: 'funny, self-deprecating, a little chaotic',
  relatable: 'painfully relatable everyday-life observations',
  motivation: 'short, punchy motivation without being cheesy',
  love: 'situationships, crushes, dating and texting',
  savage: 'confident, sassy, unbothered',
  deep: 'calm, reflective, a bit poetic',
};

export function parseQuotes(text) {
  const items = extractJson(text);
  if (!Array.isArray(items)) return null;
  const quotes = items
    .map((item) => (typeof item === 'string' ? { text: item } : item))
    .filter((item) => item && typeof item.text === 'string' && item.text.trim())
    .map((item) => ({
      text: clean(item.text, 160).replace(/^["']|["']$/g, ''),
      punchline: typeof item.punchline === 'string' && item.punchline.trim() ? clean(item.punchline, 120) : undefined,
    }))
    .slice(0, 10);
  return quotes.length ? quotes : null;
}

export async function onRequestPost({ request, env }) {
  const blocked = guard(request, env);
  if (blocked) return blocked;

  const body = await readJson(request);
  const vibe = Object.hasOwn(VIBES, body.vibe) ? body.vibe : 'funny';
  const topic = clean(body.topic, 80);

  const messages = [
    {
      role: 'system',
      content:
        'You write on-screen text for short vertical videos (TikTok/Reels) where the creator appears in the background. ' +
        'Lines must be short (under 15 words), conversational, lowercase-friendly, original, and safe for all audiences. ' +
        'No hashtags, no emojis, no quotation marks around lines, no famous quotes. ' +
        'Some lines can be two-part: a setup in "text" and a payoff in "punchline" that appears on the beat drop. ' +
        'Reply with ONLY a JSON array like [{"text":"...","punchline":"..."},{"text":"..."}].',
    },
    {
      role: 'user',
      content: `Write 8 lines. Vibe: ${VIBES[vibe]}.${topic ? ` Topic: ${topic}.` : ''} About half should have a punchline.`,
    },
  ];

  const result = await runModels(env, messages, parseQuotes);
  return result ? json({ quotes: result.parsed, model: result.model }) : json({ error: 'AI quotes are unavailable right now.' }, 502);
}

export const onRequest = () => json({ error: 'Use POST.' }, 405);
