// Shared helpers for the free Workers AI endpoints (functions/api/*).

// Cheapest first. Gemma and GLM are reasoning models: with thinking left on they
// spend the whole token budget thinking and return no text, so it is turned off.
const NO_THINKING = { chat_template_kwargs: { enable_thinking: false } };
export const MODELS = [
  { id: '@cf/google/gemma-4-26b-a4b-it', extra: NO_THINKING },
  { id: '@cf/zai-org/glm-4.7-flash', extra: NO_THINKING },
  { id: '@cf/meta/llama-3.3-70b-instruct-fp8-fast', extra: {} },
];

export const json = (body, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  });

// Best-effort per-IP limit (per Cloudflare isolate) so nobody can burn the free daily allowance.
const RATE = { windowMs: 60_000, max: 12 };
const hits = new Map();

export function rateLimited(ip, now = Date.now(), max = RATE.max) {
  const recent = (hits.get(ip) ?? []).filter((t) => now - t < RATE.windowMs);
  if (recent.length >= max) {
    hits.set(ip, recent);
    return true;
  }
  recent.push(now);
  hits.set(ip, recent);
  if (hits.size > 5000) hits.clear();
  return false;
}

/** True when the request comes from another website (our own pages are always allowed). */
export function crossSite(request) {
  if (request.headers.get('sec-fetch-site') === 'cross-site') return true;
  const origin = request.headers.get('origin');
  if (!origin) return false;
  try {
    return new URL(origin).host !== new URL(request.url).host;
  } catch {
    return true;
  }
}

/** Rejects other websites calling our endpoint, and floods. */
export function guardRequest(request, { max = RATE.max, bucket = '' } = {}) {
  if (crossSite(request)) return json({ error: 'Not allowed.' }, 403);
  const ip = request.headers.get('cf-connecting-ip') ?? 'anonymous';
  if (rateLimited(`${bucket}${ip}`, Date.now(), max)) return json({ error: 'Slow down a little and try again in a minute.' }, 429);
  return null;
}

/** Rejects other websites, a missing AI binding, and floods. */
export function guard(request, env) {
  if (crossSite(request)) return json({ error: 'Not allowed.' }, 403);
  if (!env.AI) return json({ error: 'AI is not set up for this site.' }, 503);
  return guardRequest(request);
}

export async function readJson(request, maxBytes = 4000) {
  const text = await request.text().catch(() => '');
  if (text.length > maxBytes) return {};
  try { return JSON.parse(text) ?? {}; } catch { return {}; }
}

/** The reply text from either Workers AI shape: {response} or OpenAI-style {choices}. */
export function replyText(result) {
  if (typeof result === 'string') return result;
  const choice = result?.choices?.[0];
  const content = choice?.message?.content ?? choice?.text;
  if (typeof content === 'string') return content;
  const response = result?.response;
  if (typeof response === 'string') return response;
  if (response && typeof response === 'object') return JSON.stringify(response);
  return '';
}

/** Runs the models in order until one returns text that `parse` accepts. */
export async function runModels(env, messages, parse, options = {}) {
  const skipped = [];
  for (const { id: model, extra } of MODELS) {
    try {
      const result = await env.AI.run(model, { messages, max_tokens: 700, temperature: 0.95, ...extra, ...options });
      const text = replyText(result);
      const parsed = parse(text);
      if (parsed) return { parsed, model, skipped };
      skipped.push({ model, reason: 'unusable reply', sample: text.slice(0, 160) });
    } catch (error) {
      skipped.push({ model, reason: String(error?.message ?? error).slice(0, 160) });
    }
  }
  return null;
}

/** Every balanced top-level JSON array/object in a reply that parses, in order. */
export function jsonBlocks(text) {
  const blocks = [];
  for (let i = 0; i < text.length; i++) {
    if (text[i] !== '[' && text[i] !== '{') continue;
    let depth = 0;
    let inString = false;
    for (let j = i; j < text.length; j++) {
      const c = text[j];
      if (inString) {
        if (c === '\\') j++;
        else if (c === '"') inString = false;
      } else if (c === '"') inString = true;
      else if (c === '[' || c === '{') depth++;
      else if (c === ']' || c === '}') {
        depth--;
        if (depth === 0) {
          try {
            blocks.push(JSON.parse(text.slice(i, j + 1)));
            i = j;
          } catch {
            // not JSON: keep scanning from the next character
          }
          break;
        }
      }
    }
  }
  return blocks;
}

/**
 * Pulls JSON out of a model reply. With '[' it returns one array, joining
 * replies that come as several arrays (one per line); with '{' the first object.
 */
export function extractJson(text, open = '[', close = ']') {
  const start = text.indexOf(open);
  const end = text.lastIndexOf(close);
  if (start >= 0 && end > start) {
    try { return JSON.parse(text.slice(start, end + 1)); } catch { /* fall through */ }
  }
  const blocks = jsonBlocks(text);
  if (open === '[') {
    const arrays = blocks.filter(Array.isArray);
    if (arrays.length) return arrays.flat();
    const objects = blocks.filter((b) => b && typeof b === 'object');
    return objects.length ? objects : null;
  }
  return blocks.find((b) => b && typeof b === 'object' && !Array.isArray(b)) ?? null;
}

export const clean = (value, max) => String(value ?? '').replace(/[\r\n]+/g, ' ').trim().slice(0, max);
