// POST /api/caption → post captions + hashtags for a finished edit (Workers AI, free tier).
import { clean, extractJson, guard, json, readJson, runModels } from '../../lib/ai.js';

export function parseCaption(text) {
  const data = extractJson(text, '{', '}');
  if (!data || typeof data !== 'object') return null;
  const captions = (Array.isArray(data.captions) ? data.captions : [])
    .filter((c) => typeof c === 'string' && c.trim())
    .map((c) => clean(c, 150))
    .slice(0, 4);
  const hashtags = [...new Set((Array.isArray(data.hashtags) ? data.hashtags : [])
    .filter((h) => typeof h === 'string')
    .map((h) => `#${h.replace(/[^\p{L}\p{N}_]/gu, '')}`.toLowerCase())
    .filter((h) => h.length > 2 && h.length <= 30))]
    .slice(0, 12);
  return captions.length && hashtags.length ? { captions, hashtags } : null;
}

export async function onRequestPost({ request, env }) {
  const blocked = guard(request, env);
  if (blocked) return blocked;

  const body = await readJson(request);
  const quote = clean(body.quote, 160);
  const punchline = clean(body.punchline, 120);
  const category = clean(body.category, 30);

  const messages = [
    {
      role: 'system',
      content:
        'You write TikTok/Instagram Reels post captions. The video shows the creator in the background with on-screen text. ' +
        'Write captions that drive comments and shares (questions, "tag someone", relatable reactions). ' +
        'Each caption is under 12 words and may use one emoji. Then give hashtags: 3 broad (like #fyp) and 6 niche ones that fit the text. ' +
        'Keep everything safe for all audiences. Reply with ONLY JSON: {"captions":["..."],"hashtags":["#..."]}.',
    },
    {
      role: 'user',
      content: `On-screen text: ${quote || '(no text, aesthetic edit)'}${punchline ? ` / punchline: ${punchline}` : ''}${category ? `. Category: ${category}` : ''}. Write 3 captions.`,
    },
  ];

  const result = await runModels(env, messages, parseCaption);
  return result ? json({ ...result.parsed, model: result.model }) : json({ error: 'Captions are unavailable right now.' }, 502);
}

export const onRequest = () => json({ error: 'Use POST.' }, 405);
