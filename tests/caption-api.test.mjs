import assert from 'node:assert/strict';
import test from 'node:test';
import { onRequestPost, parseCaption } from '../functions/api/caption.js';
import { rateLimited, replyText } from '../lib/ai.js';

const post = (env, body) =>
  onRequestPost({ env, request: new Request('https://x/api/caption', { method: 'POST', body: JSON.stringify(body) }) });

test('returns captions and cleaned hashtags', async () => {
  const env = {
    AI: {
      run: async (_m, input) => {
        assert.match(input.messages[1].content, /leg day/);
        return { response: 'Here: {"captions":["tag your gym buddy 💪","is this you?"],"hashtags":["#fyp","GymTok","#leg day","#a"]}' };
      },
    },
  };
  const res = await post(env, { quote: 'leg day again', category: 'gym' });
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.deepEqual(data.captions, ['tag your gym buddy 💪', 'is this you?']);
  assert.deepEqual(data.hashtags, ['#fyp', '#gymtok', '#legday']);
});

test('unusable output gives 502 so the app uses offline captions', async () => {
  const env = { AI: { run: async () => ({ response: 'sorry' }) } };
  assert.equal((await post(env, { quote: 'x' })).status, 502);
  assert.equal(parseCaption('{"captions":[],"hashtags":["#a1"]}'), null);
});

test('rate limiter allows a burst then blocks, per IP', () => {
  const now = 1_000_000;
  for (let i = 0; i < 12; i++) assert.equal(rateLimited('1.2.3.4', now + i), false);
  assert.equal(rateLimited('1.2.3.4', now + 20), true);
  assert.equal(rateLimited('5.6.7.8', now + 20), false);
  assert.equal(rateLimited('1.2.3.4', now + 61_000), false); // window passed
});

test('reads OpenAI-style chat replies from the first model', async () => {
  const models = [];
  const env = {
    AI: {
      run: async (model) => {
        models.push(model);
        return {
          object: 'chat.completion',
          choices: [{ index: 0, message: { role: 'assistant', content: '{"captions":["same"],"hashtags":["#fyp"]}' } }],
        };
      },
    },
  };
  const res = await post(env, { quote: 'naps' });
  assert.equal(res.status, 200);
  assert.deepEqual((await res.json()).captions, ['same']);
  assert.equal(models.length, 1);
});

test('replyText handles every reply shape', () => {
  assert.equal(replyText('plain'), 'plain');
  assert.equal(replyText({ response: 'r' }), 'r');
  assert.equal(replyText({ response: { a: 1 } }), '{"a":1}');
  assert.equal(replyText({ choices: [{ message: { content: 'c' } }] }), 'c');
  assert.equal(replyText({ choices: [{ text: 't' }] }), 't');
  assert.equal(replyText(null), '');
});
