// AI study material, Generate here (spec §6): one gateway for every study-AI route. It picks a
// provider (the slot: Stage 4 registers `workers`; a `chatgpt` one would join it, nothing else
// changing), runs it through the AI allowance (allowance.js: the caps, extras bought with coins,
// the neuron ceiling and the give-back), builds the prompt from src/core/study-prompts.ts, asks
// with askJson, and keeps what fits by src/core/study-answers.ts. Use your own AI never reaches
// here: the browser builds the same prompt and reads the pasted answer itself.

import { json, readJson, HttpError } from './http.js';
import { requireUser } from './auth.js';
import { requireAdmin } from './admin.js';
import { cardsStatus, openAllowance, studyAiAdmin, usesLeft, validateCaps } from './allowance.js';
import { askJson, modelAnswer } from './ai.js';
import { cardsPrompt, cutText, HERE_LIMIT, LEVELS, TOPIC_MAX } from '../src/core/study-prompts.ts';
import { checkCards, CARDS_MAX, parseAnswer } from '../src/core/study-answers.ts';

export const MODEL = '@cf/openai/gpt-oss-120b';

/* ── the provider slot ── */
/** Workers AI on Cloudflare's free allowance: the model outline reads use. */
export const workersProvider = {
  id: 'workers',
  available: (env) => !!env.AI,
  /* `usage` is the AI allowance's tally, filled as each model call reports its tokens: a run that ends
     in an error (an answer with no cards, a timeout after a first call) has still cost what it counted */
  async run(env, prompt, clean, what, usage = null) {
    const answer = await askJson(env.AI, MODEL, {
      messages: [{ role: 'system', content: prompt.system }, { role: 'user', content: prompt.user }],
      max_tokens: 6000,
    }, clean, what, { onUsage: (u) => usage?.add(MODEL, u) });
    return { answer, usage, model: MODEL };
  },
};
/** The registered providers, first available first. Tests add a fake one; nothing else changes. */
export const PROVIDERS = [workersProvider];

/** GET /api/study-ai/status: which providers, uses left today, extras still buyable, and whether the day's ceiling is open. */
export async function studyAiStatus(env, userId, now = Date.now()) {
  return { providers: PROVIDERS.filter((p) => p.available(env)).map((p) => p.id), ...await cardsStatus(env.DB, userId, now) };
}

/* What the browser sends for cards: the material as text (it has the class's rows itself), the count and the level. */
function cardRequest(body) {
  if (!body || typeof body !== 'object') throw new HttpError(400, { error: 'invalid', field: 'body' });
  const src = body.sources && typeof body.sources === 'object' ? body.sources : {};
  const text = (v, field, max, cut = false) => {
    if (v === undefined || v === null || v === '') return '';
    if (typeof v !== 'string') throw new HttpError(400, { error: 'invalid', field });
    if (v.length > max) {
      if (cut) return cutText(v, max); /* a long PDF: cut at a page or line break; the model sees HERE_LIMIT of it anyway */
      throw new HttpError(413, { error: 'material_too_large' });
    }
    return v;
  };
  const sources = { classData: text(src.classData, 'classData', 60_000, true), text: text(src.text, 'text', 60_000, true), topic: text(src.topic, 'topic', TOPIC_MAX) };
  if (!sources.classData.trim() && !sources.text.trim() && !sources.topic.trim()) throw new HttpError(400, { error: 'invalid', field: 'sources' });
  const count = body.count;
  if (!Number.isInteger(count) || count < 1 || count > CARDS_MAX) throw new HttpError(400, { error: 'invalid', field: 'count' });
  const level = body.level ?? 'exam';
  if (!LEVELS.includes(level)) throw new HttpError(400, { error: 'invalid', field: 'level' });
  if (body.provider !== undefined && typeof body.provider !== 'string') throw new HttpError(400, { error: 'invalid', field: 'provider' });
  return { sources, count, level, provider: body.provider };
}

/**
 * POST /api/study-ai/cards: flashcards, a preview (nothing is saved). Opens the AI allowance
 * (refused at the day's ceiling: 429 study_ai_busy), claims a use (spent: 429 study_ai_cap
 * {retryAfter, extra}), runs the provider and settles: the neurons are recorded either way, and
 * the use comes back when the model fails. Every refusal and failure says `paste: true`, so the
 * browser offers Use your own AI at once.
 */
export async function generateCards(env, userId, body, now = Date.now(), providers = PROVIDERS) {
  const req = cardRequest(body);
  const provider = providers.find((p) => (!req.provider || p.id === req.provider) && p.available(env));
  if (!provider) throw new HttpError(503, { error: 'study_ai_unavailable', paste: true });
  const ticket = await openAllowance(env, userId, 'cards', now);
  await ticket.claim();
  let result;
  try {
    const prompt = cardsPrompt(req.sources, { count: req.count, level: req.level }, HERE_LIMIT);
    result = await provider.run(env, prompt, (answer) => {
      const read = checkCards(safeParse(answer), req.count);
      if (!read.items.length) throw new HttpError(502, { error: 'outline_unreadable' });
      return read;
    }, 'study-ai:cards', ticket.usage);
  } catch (e) {
    await ticket.failed(e instanceof HttpError ? e.body?.error : 'outline_unavailable');
    throw e instanceof HttpError ? Object.assign(e, { body: { ...e.body, paste: true } }) : new HttpError(503, { error: 'outline_unavailable', paste: true });
  }
  /* a provider that reports its tokens with the answer, not into the tally */
  if (result.usage && result.usage !== ticket.usage) ticket.usage.add(result.model, result.usage);
  await ticket.done(provider.id);
  console.log(`study-ai:cards ${provider.id} ${result.model} in=${ticket.usage.prompt_tokens} out=${ticket.usage.completion_tokens} neurons≈${ticket.usage.neurons}`);
  const { left } = await usesLeft(env.DB, userId, 'cards', now);
  return { cards: result.answer.items, provider: provider.id, left };
}
/* askJson hands `clean` the model's reply: an object in JSON mode, else text; study-answers reads the text */
function safeParse(answer) {
  const a = modelAnswer(answer);
  return typeof a === 'string' ? parseAnswer(a) : a;
}

const route = (path) => new RegExp(`^/api/${path}$`);
export const studyAiRoutes = [
  ['GET', route('study-ai/status'), async ({ request, env }) => json(await studyAiStatus(env, await requireUser(request, env)))],
  ['POST', route('study-ai/cards'), async ({ request, env }) => json(await generateCards(env, await requireUser(request, env), await readJson(request)))],
  ['GET', route('admin/study-ai'), async ({ request, env }) => { await requireAdmin(request, env); return json(await studyAiAdmin(env.DB)); }],
  ['PUT', route('admin/study-ai/caps'), async ({ request, env }) => {
    await requireAdmin(request, env);
    const caps = validateCaps(await readJson(request));
    await env.DB.prepare("INSERT INTO app_meta (key, value, updated_at) VALUES ('studyai_caps', ?1, ?2) ON CONFLICT (key) DO UPDATE SET value = ?1, updated_at = ?2")
      .bind(JSON.stringify(caps), Date.now()).run();
    return json(await studyAiAdmin(env.DB));
  }],
];
