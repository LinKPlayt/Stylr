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

// The prompt's own examples, which smaller models sometimes echo back.
const EXAMPLES = ['me opening the fridge for the 9th time', 'my toxic trait is thinking 10 minutes is enough to get ready'];

const str = (value) => (typeof value === 'string' && value.trim() ? value : null);

export function parseQuotes(text) {
  const items = extractJson(text);
  if (!Array.isArray(items)) return null;
  const quotes = [];
  for (const raw of items) {
    const item = typeof raw === 'string' ? { text: raw } : raw;
    if (!item || typeof item !== 'object') continue;
    const line = str(item.text);
    const punchline = str(item.punchline);
    const last = quotes.at(-1);
    if (!line) {
      // Some models put the payoff in its own {"punchline": ...} entry.
      if (punchline && last && !last.punchline) last.punchline = clean(punchline, 120);
      continue;
    }
    if (EXAMPLES.includes(line.trim().toLowerCase())) continue;
    quotes.push({
      text: clean(line, 160).replace(/^["']|["']$/g, ''),
      punchline: punchline ? clean(punchline, 120) : undefined,
    });
  }
  return quotes.length ? quotes.slice(0, 10) : null;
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
        'Write like a real person posting, specific and a little unexpected, never generic. ' +
        'Good examples: {"text":"me opening the fridge for the 9th time","punchline":"in case something new spawned"} ' +
        '{"text":"my toxic trait is thinking 10 minutes is enough to get ready"}. ' +
        'Reply with ONLY one JSON array holding all the lines, like [{"text":"...","punchline":"..."},{"text":"..."}].',
    },
    {
      role: 'user',
      content: `Write 8 lines. Vibe: ${VIBES[vibe]}.${topic ? ` Topic: ${topic}.` : ''} About half should have a punchline.`,
    },
  ];

  const result = await runModels(env, messages, parseQuotes);
  return result ? json({ quotes: result.parsed, model: result.model, skipped: result.skipped }) : json({ error: 'AI quotes are unavailable right now.' }, 502);
}

export const onRequest = () => json({ error: 'Use POST.' }, 405);
