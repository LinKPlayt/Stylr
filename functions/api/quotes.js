// Cloudflare Pages Function: POST /api/quotes → fresh quote ideas from Workers AI.
// Workers AI's free allowance (10,000 "neurons" per day) covers on the order of a thousand
// requests a day with the small model below. On the free plan, requests past the allowance
// fail instead of costing money, and the app then falls back to its built-in quotes.

const MODELS = [
  '@cf/meta/llama-3.1-8b-instruct',
  '@cf/meta/llama-3.3-70b-instruct-fp8-fast',
  '@cf/mistral/mistral-7b-instruct-v0.1',
];

const VIBES = {
  funny: 'funny, self-deprecating, a little chaotic',
  relatable: 'painfully relatable everyday-life observations',
  motivation: 'short, punchy motivation without being cheesy',
  love: 'situationships, crushes, dating and texting',
  savage: 'confident, sassy, unbothered',
  deep: 'calm, reflective, a bit poetic',
};

const json = (body, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  });

function parseQuotes(raw) {
  const text = typeof raw === 'string' ? raw : JSON.stringify(raw ?? '');
  const start = text.indexOf('[');
  const end = text.lastIndexOf(']');
  if (start < 0 || end <= start) return [];
  let items;
  try {
    items = JSON.parse(text.slice(start, end + 1));
  } catch {
    return [];
  }
  if (!Array.isArray(items)) return [];
  return items
    .map((item) => (typeof item === 'string' ? { text: item } : item))
    .filter((item) => item && typeof item.text === 'string' && item.text.trim())
    .map((item) => ({
      text: item.text.trim().slice(0, 160),
      punchline: typeof item.punchline === 'string' && item.punchline.trim() ? item.punchline.trim().slice(0, 120) : undefined,
    }))
    .slice(0, 10);
}

export async function onRequestPost({ request, env }) {
  if (!env.AI) return json({ error: 'AI is not set up for this site.' }, 503);

  const body = await request.json().catch(() => ({}));
  const vibe = Object.hasOwn(VIBES, body.vibe) ? body.vibe : 'funny';
  const topic = String(body.topic ?? '').replace(/[\r\n]+/g, ' ').trim().slice(0, 80);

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

  for (const model of MODELS) {
    try {
      const result = await env.AI.run(model, { messages, max_tokens: 700, temperature: 0.95 });
      const quotes = parseQuotes(result?.response ?? result);
      if (quotes.length) return json({ quotes, model });
    } catch {
      // try the next model
    }
  }
  return json({ error: 'AI quotes are unavailable right now.' }, 502);
}

export function onRequest() {
  return json({ error: 'Use POST.' }, 405);
}
