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
  const response = await fetch('quotes.json');
  library = await response.json();
  return library;
}

async function postJson(path, body) {
  const response = await fetch(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || 'Unavailable right now.');
  return data;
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

/** Offline captions when the AI isn't available. */
export function localCaptions(quote) {
  const tags = TAGS[quote?.category] ?? TAGS.relatable;
  return {
    captions: [
      'be honest… is this you? 😭',
      'tag someone who needs to see this',
      quote?.punchline ? 'the ending though 💀' : 'no because why is this so true',
    ],
    hashtags: [...BROAD.slice(0, 3), ...tags],
  };
}

export async function generateCaption(quote) {
  try {
    const data = await postJson('api/caption', {
      quote: quote?.text ?? '',
      punchline: quote?.punchline ?? '',
      category: quote?.category ?? '',
    });
    if (data.captions?.length && data.hashtags?.length) return { ...data, ai: true };
  } catch {}
  return { ...localCaptions(quote), ai: false };
}
