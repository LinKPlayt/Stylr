// Shared helpers for the free Workers AI endpoints (functions/api/*).

export const MODELS = [
  '@cf/meta/llama-3.1-8b-instruct',
  '@cf/meta/llama-3.3-70b-instruct-fp8-fast',
  '@cf/mistral/mistral-7b-instruct-v0.1',
];

export const json = (body, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  });

// Best-effort per-IP limit (per Cloudflare isolate) so nobody can burn the free daily allowance.
const RATE = { windowMs: 60_000, max: 12 };
const hits = new Map();

export function rateLimited(ip, now = Date.now()) {
  const recent = (hits.get(ip) ?? []).filter((t) => now - t < RATE.windowMs);
  if (recent.length >= RATE.max) {
    hits.set(ip, recent);
    return true;
  }
  recent.push(now);
  hits.set(ip, recent);
  if (hits.size > 5000) hits.clear();
  return false;
}

/** Rejects other websites calling our endpoint, missing AI binding, and floods. */
export function guard(request, env) {
  const origin = request.headers.get('origin');
  if (origin) {
    try {
      if (new URL(origin).host !== new URL(request.url).host) return json({ error: 'Not allowed.' }, 403);
    } catch {
      return json({ error: 'Not allowed.' }, 403);
    }
  }
  if (!env.AI) return json({ error: 'AI is not set up for this site.' }, 503);
  const ip = request.headers.get('cf-connecting-ip') ?? 'anonymous';
  if (rateLimited(ip)) return json({ error: 'Slow down a little and try again in a minute.' }, 429);
  return null;
}

export async function readJson(request, maxBytes = 4000) {
  const text = await request.text().catch(() => '');
  if (text.length > maxBytes) return {};
  try { return JSON.parse(text) ?? {}; } catch { return {}; }
}

/** Runs the models in order until one returns text that `parse` accepts. */
export async function runModels(env, messages, parse, options = {}) {
  for (const model of MODELS) {
    try {
      const result = await env.AI.run(model, { messages, max_tokens: 700, temperature: 0.95, ...options });
      const raw = result?.response ?? result;
      const parsed = parse(typeof raw === 'string' ? raw : JSON.stringify(raw ?? ''));
      if (parsed) return { parsed, model };
    } catch {
      // try the next model
    }
  }
  return null;
}

/** Pulls the first JSON array/object out of a model reply. */
export function extractJson(text, open = '[', close = ']') {
  const start = text.indexOf(open);
  const end = text.lastIndexOf(close);
  if (start < 0 || end <= start) return null;
  try { return JSON.parse(text.slice(start, end + 1)); } catch { return null; }
}

export const clean = (value, max) => String(value ?? '').replace(/[\r\n]+/g, ' ').trim().slice(0, max);
