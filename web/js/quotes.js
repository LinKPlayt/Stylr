export const CATEGORIES = {
  saved: '★ Saved',
  relatable: 'Relatable',
  funny: 'Funny',
  motivation: 'Motivation',
  love: 'Love',
  work: 'Work',
  gym: 'Gym',
  confidence: 'Confidence',
  pov: 'POV',
};

export const AI_VIBES = {
  funny: 'Funny',
  relatable: 'Relatable',
  savage: 'Savage',
  love: 'Love',
  motivation: 'Motivation',
  deep: 'Deep',
};

let library = null;

export async function loadLibrary() {
  if (library) return library;
  try {
    const response = await fetch('quotes.json');
    const list = await response.json();
    if (Array.isArray(list) && list.length) library = list;
  } catch {}
  return library ?? []; // not kept on failure, so the next visit tries again
}

async function postJson(path, body, timeout = 20_000) {
  // A hung connection gives up instead of spinning forever.
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  try {
    const response = await fetch(path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || 'Unavailable right now.');
    return data;
  } finally {
    clearTimeout(timer);
  }
}

/** Asks the free Workers AI endpoint for new lines. Throws if it isn't available. */
export async function generateQuotes(vibe, topic) {
  const data = await postJson('api/quotes', { vibe, topic });
  if (!Array.isArray(data.quotes) || !data.quotes.length) throw new Error('No ideas came back.');
  return data.quotes.map((q, i) => ({ id: `ai-${Date.now()}-${i}`, category: 'ai', ...q }));
}

const TAGS = {
  relatable: ['#relatable', '#mood', '#thisisme', '#reallife', '#same'],
  funny: ['#funny', '#comedy', '#lol', '#humor', '#memes'],
  motivation: ['#motivation', '#mindset', '#glowup', '#grind', '#selfimprovement'],
  love: ['#situationship', '#dating', '#crush', '#relationships', '#love'],
  work: ['#worklife', '#9to5', '#corporatelife', '#officehumor', '#mondaymood'],
  gym: ['#gymtok', '#gymhumor', '#fitness', '#legday', '#workout'],
  confidence: ['#confidence', '#maincharacter', '#selflove', '#glowup', '#itsgiving'],
  pov: ['#pov', '#relatable', '#mood', '#vibes', '#trend'],
};
const BROAD = ['#fyp', '#foryou', '#viral', '#aesthetic'];

const LOCAL_CAPTIONS = [
  'be honest… is this you? 😭',
  'tag someone who needs to see this',
  'no because why is this so true',
  'send this to your bestie 👀',
  'who else is like this',
  'rate this 1-10 in the comments',
  'i said what i said',
  'the accuracy is scary',
  'tell me i’m not the only one',
  'this one’s for the group chat',
  'not me posting this at this hour',
  'comment if you felt this',
];

/** Offline captions when the AI isn't available (a different set each time). */
export function localCaptions(quote, random = Math.random) {
  const tags = TAGS[quote?.category] ?? TAGS.relatable;
  const pool = LOCAL_CAPTIONS.slice();
  if (quote?.punchline) pool.push('the ending though 💀', 'wait for it… 💀');
  for (let i = pool.length - 1; i > 0; i--) { const j = Math.floor(random() * (i + 1)); [pool[i], pool[j]] = [pool[j], pool[i]]; }
  return { captions: pool.slice(0, 3), hashtags: [...BROAD.slice(0, 3), ...tags] };
}

export async function generateCaption(quote) {
  try {
    const data = await postJson('api/caption', {
      quote: quote?.text ?? '',
      punchline: quote?.punchline ?? '',
      category: quote?.category ?? '',
    }, 12_000);
    if (data.captions?.length && data.hashtags?.length) return { ...data, ai: true };
  } catch {}
  return { ...localCaptions(quote), ai: false };
}
