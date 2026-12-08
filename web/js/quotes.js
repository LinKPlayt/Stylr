export const CATEGORIES = {
  relatable: 'Relatable',
  funny: 'Funny',
  motivation: 'Motivation',
  love: 'Love',
  work: 'Work',
  gym: 'Gym',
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

/** Asks the free Workers AI endpoint for new lines. Throws if it isn't available. */
export async function generateQuotes(vibe, topic) {
  const response = await fetch('api/quotes', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ vibe, topic }),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || !Array.isArray(data.quotes) || !data.quotes.length) {
    throw new Error(data.error || 'AI quotes are unavailable right now.');
  }
  return data.quotes.map((q, i) => ({ id: `ai-${Date.now()}-${i}`, category: 'ai', ...q }));
}
