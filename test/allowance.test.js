// The AI allowance (worker/allowance.js): every Workers AI call claims a use, runs, then settles.
// The give-back, the window a use is claimed in, the extras bought with coins, and the neuron
// ceiling that reads and card runs share.
import { env } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { signIn } from './helpers.js';
import { cardsStatus, GIVEN_BACK, neuronsOf, openAllowance, studyAiAdmin, usesLeft } from '../worker/allowance.js';
import { OUTLINE_DAILY_LIMIT } from '../worker/limits.js';
import { HttpError } from '../worker/http.js';

const GPT = '@cf/openai/gpt-oss-120b', SCOUT = '@cf/meta/llama-4-scout-17b-16e-instruct';
const tokens = { prompt_tokens: 3000, completion_tokens: 2000 };
const e = { DB: env.DB };
let n = 0;
const user = async () => { const name = 'al-' + ++n; await signIn(name); return 'u-' + name; };
const caps = (c) => env.DB.prepare("INSERT INTO app_meta (key, value, updated_at) VALUES ('studyai_caps', ?1, 1) ON CONFLICT (key) DO UPDATE SET value = ?1").bind(JSON.stringify(c)).run();
const clearMeta = () => env.DB.prepare("DELETE FROM app_meta WHERE key GLOB 'studyai_*'").run();
/* one claimed run that fails with `code`: whether its use came back */
const failedRun = async (id, kind, code, now) => { const t = await openAllowance(e, id, kind, now); await t.claim(); return t.failed(code); };
/* what POST /api/buddy/buy {sku: 'ai'} writes (worker/buddy.js) */
const buyExtra = (id, day, level, at) => env.DB.prepare("INSERT INTO buddy_ledger (user_id, source, kind, amount, day, at) VALUES (?, ?, 'spend', -60, ?, ?)")
  .bind(id, `buy:ai:${day}:${level}`, day, at).run();
const claimed = async (id, kind, now) => (await openAllowance(e, id, kind, now)).claim();

describe('the give-back', () => {
  it('is one set of four codes for every kind', () => {
    expect([...GIVEN_BACK].sort()).toEqual(['ai_timeout', 'outline_quota', 'outline_unavailable', 'outline_unreadable']);
  });

  it('claim, then failed(\'ai_timeout\'), gives the use back', async () => {
    const id = await user();
    for (const kind of ['reads', 'cards']) expect(await failedRun(id, kind, 'ai_timeout')).toBe(true);
    expect(await usesLeft(env.DB, id, 'reads')).toEqual({ left: OUTLINE_DAILY_LIMIT, limit: OUTLINE_DAILY_LIMIT });
    expect((await usesLeft(env.DB, id, 'cards')).left).toBe(3);
  });

  it('reads: failed(\'outline_unreadable\') gives the use back', async () => {
    const id = await user();
    expect(await failedRun(id, 'reads', 'outline_unreadable')).toBe(true);
    expect((await usesLeft(env.DB, id, 'reads')).left).toBe(OUTLINE_DAILY_LIMIT);
  });

  it('keeps the use for a code outside the set, and has nothing to give for a run never claimed', async () => {
    const id = await user();
    expect(await failedRun(id, 'reads', 'outline_empty')).toBe(false);
    expect(await (await openAllowance(e, id, 'reads')).failed('ai_timeout')).toBe(false);
    expect((await usesLeft(env.DB, id, 'reads')).left).toBe(OUTLINE_DAILY_LIMIT - 1);
  });

  it('the fourth failure in a day is not given back (decision Q8a, audit S2)', async () => {
    const id = await user();
    const given = [];
    for (let i = 0; i < 4; i++) given.push(await failedRun(id, 'cards', 'outline_unavailable'));
    expect(given).toEqual([true, true, true, false]);
    expect((await usesLeft(env.DB, id, 'cards')).left).toBe(2);
    /* each kind has its own three */
    expect(await failedRun(id, 'reads', 'outline_unavailable')).toBe(true);
  });

  it('gives a use back to the window it was claimed in, not one that started since (audit L6)', async () => {
    const id = await user(), key = 'studyai:' + id;
    const t = await openAllowance(e, id, 'cards');
    await t.claim();
    /* the model fails after the day's window has rolled over and the new one holds a claim */
    await env.DB.prepare('UPDATE request_limits SET hits = 1, reset_at = reset_at + 86400000 WHERE key = ?').bind(key).run();
    await t.failed('ai_timeout');
    expect((await env.DB.prepare('SELECT hits FROM request_limits WHERE key = ?').bind(key).first()).hits).toBe(1);
  });
});

describe('the uses', () => {
  it('reads: refused at the day\'s limit as outline_limit; the window counts down and comes back when it ends', async () => {
    const api = await signIn('al-reads-left'), id = 'u-al-reads-left';
    expect(await (await api('/api/ai/reads')).json()).toEqual({ left: OUTLINE_DAILY_LIMIT, limit: OUTLINE_DAILY_LIMIT });
    await env.DB.prepare('INSERT INTO request_limits VALUES (?, ?, ?)').bind('outline:' + id, 3, Date.now() + 60000).run();
    expect(await (await api('/api/ai/reads')).json()).toEqual({ left: OUTLINE_DAILY_LIMIT - 3, limit: OUTLINE_DAILY_LIMIT });
    expect(await usesLeft(env.DB, id, 'reads', Date.now() + 61000)).toEqual({ left: OUTLINE_DAILY_LIMIT, limit: OUTLINE_DAILY_LIMIT });
    await env.DB.prepare('UPDATE request_limits SET hits = ? WHERE key = ?').bind(OUTLINE_DAILY_LIMIT, 'outline:' + id).run();
    const over = await claimed(id, 'reads').catch((x) => x);
    expect(over).toBeInstanceOf(HttpError);
    expect([over.status, over.body.error, over.headers['retry-after']]).toEqual([429, 'outline_limit', String(over.body.retryAfter)]);
  });

  it('cards: stops at 3 a day with paste: true; an extra bought today adds one', async () => {
    await clearMeta();
    const id = await user(), today = new Date().toISOString().slice(0, 10);
    for (let i = 0; i < 3; i++) await claimed(id, 'cards');
    await expect(claimed(id, 'cards')).rejects.toMatchObject({ status: 429, body: { error: 'study_ai_cap', paste: true, extra: false, retryAfter: expect.any(Number) } });
    await buyExtra(id, today, 1, 1);
    expect((await usesLeft(env.DB, id, 'cards')).left).toBe(1);
    await claimed(id, 'cards');
    expect((await usesLeft(env.DB, id, 'cards')).left).toBe(0);
    expect((await cardsStatus(env.DB, id)).extraLeft).toBe(1);
  });

  it('a row with enabled=0 means no extra offered on study_ai_cap', async () => {
    await clearMeta();
    const id = await user();
    await env.DB.prepare("INSERT INTO buddy_settings (user_id, enabled, tz) VALUES (?, 0, 'UTC')").bind(id).run();
    for (let i = 0; i < 3; i++) await claimed(id, 'cards');
    await expect(claimed(id, 'cards')).rejects.toMatchObject({ status: 429, body: { error: 'study_ai_cap', extra: false } });
    await env.DB.prepare('UPDATE buddy_settings SET enabled = 1 WHERE user_id = ?').bind(id).run();
    await expect(claimed(id, 'cards')).rejects.toMatchObject({ status: 429, body: { error: 'study_ai_cap', extra: true } });
  });

  it('an extra bought the morning after a late day of extras still adds a use: one purchase, one use', async () => {
    await clearMeta();
    const id = await user();
    const d1 = Date.UTC(2026, 10, 10, 22, 0);                                  /* day one, 22:00 UTC: two extras, all five uses */
    await buyExtra(id, '2026-11-10', 1, d1 - 60_000);
    await buyExtra(id, '2026-11-10', 2, d1 - 60_000);
    for (let i = 0; i < 5; i++) await claimed(id, 'cards', d1 + i * 60_000);
    await expect(claimed(id, 'cards', d1 + 6 * 60_000)).rejects.toMatchObject({ status: 429 });
    /* day two, 08:00: the 24 hours since the first use are not over, so the five uses still count, and so must the extras that paid for two of them */
    const d2 = Date.UTC(2026, 10, 11, 8, 0);
    expect(await cardsStatus(env.DB, id, d2)).toMatchObject({ left: 0, extraLeft: 2 });
    await buyExtra(id, '2026-11-11', 1, d2);
    expect(await cardsStatus(env.DB, id, d2)).toMatchObject({ left: 1, extraLeft: 1 });
    await claimed(id, 'cards', d2 + 60_000);
    await expect(claimed(id, 'cards', d2 + 120_000)).rejects.toMatchObject({ status: 429, body: { error: 'study_ai_cap', extra: false } });
    await buyExtra(id, '2026-11-11', 2, d2 + 180_000);
    await claimed(id, 'cards', d2 + 240_000);
    expect((await usesLeft(env.DB, id, 'cards', d2 + 240_000)).left).toBe(0);
    /* once the 24 hours are over the count starts again: the free three and today's two extras */
    const d3 = d1 + 24 * 3_600_000 + 60_000;
    expect(await cardsStatus(env.DB, id, d3)).toMatchObject({ left: 5, extraLeft: 0 });
  });
});

describe('the neuron ceiling', () => {
  it('prices each model by its own rate', () => {
    expect(neuronsOf(GPT, tokens)).toBe(Math.ceil((3000 * 31_818 + 2000 * 68_182) / 1e6));
    expect(neuronsOf(SCOUT, tokens)).toBe(Math.ceil((3000 * 24_545 + 2000 * 77_273) / 1e6));
    expect(neuronsOf(SCOUT, {})).toBe(0);
  });

  it('open refuses at the ceiling', async () => {
    await clearMeta();
    await caps({ perUser: 3, extraMax: 2, ceiling: 100 });
    try {
      const id = await user();
      const t = await openAllowance(e, id, 'cards');
      await t.claim();
      t.usage.add(GPT, tokens);
      await t.done('workers');
      await expect(openAllowance(e, id, 'reads')).rejects.toMatchObject({ status: 429, body: { error: 'ai_busy' } });
      await expect(openAllowance(e, id, 'cards')).rejects.toMatchObject({ status: 429, body: { error: 'study_ai_busy', paste: true } });
    } finally { await clearMeta(); }
  });

  it('a ticket opened before the ceiling was reached can still claim and settle after it', async () => {
    await clearMeta();
    await caps({ perUser: 3, extraMax: 2, ceiling: 100 });
    try {
      const id = await user(), other = await user();
      const early = await openAllowance(e, id, 'reads');
      const t = await openAllowance(e, other, 'cards');
      await t.claim();
      t.usage.add(GPT, tokens);
      await t.done('workers');
      await expect(openAllowance(e, other, 'reads')).rejects.toMatchObject({ status: 429, body: { error: 'ai_busy' } });
      await early.claim();
      early.usage.add(SCOUT, tokens);
      await early.done();
      expect((await usesLeft(env.DB, id, 'reads')).left).toBe(OUTLINE_DAILY_LIMIT - 1);
      expect((await studyAiAdmin(env.DB)).today.byKind.reads).toBe(neuronsOf(SCOUT, tokens));
    } finally { await clearMeta(); }
  });

  it('a read\'s neurons count toward the ceiling a card run sees', async () => {
    await clearMeta();
    await caps({ perUser: 3, extraMax: 2, ceiling: 300 });
    try {
      const id = await user();
      const read = await openAllowance(e, id, 'reads');
      await read.claim();
      read.usage.add(SCOUT, tokens);
      await read.done();
      const failed = await openAllowance(e, id, 'reads');
      await failed.claim();
      failed.usage.add(GPT, tokens);
      await failed.failed('outline_unreadable');
      await expect(openAllowance(e, id, 'cards')).rejects.toMatchObject({ status: 429, body: { error: 'study_ai_busy' } });
      const today = (await studyAiAdmin(env.DB)).today;
      const spent = neuronsOf(SCOUT, tokens) + neuronsOf(GPT, tokens);
      /* reads count neurons, never generations or providers */
      expect(today).toMatchObject({ neurons: spent, generations: 0, byProvider: {}, byKind: { reads: spent } });
      expect((await cardsStatus(env.DB, id)).globalOpen).toBe(false);
    } finally { await clearMeta(); }
  });

  it('a card run counts one generation for its provider, a failed one only its neurons', async () => {
    await clearMeta();
    const id = await user();
    const ok = await openAllowance(e, id, 'cards');
    await ok.claim();
    ok.usage.add(GPT, tokens);
    await ok.done('workers');
    const bad = await openAllowance(e, id, 'cards');
    await bad.claim();
    bad.usage.add(GPT, tokens);
    await bad.failed('outline_unreadable');
    expect((await studyAiAdmin(env.DB)).today).toMatchObject({ neurons: 2 * neuronsOf(GPT, tokens), generations: 1, byProvider: { workers: 1 }, byKind: { cards: 2 * neuronsOf(GPT, tokens) } });
    await clearMeta();
  });
});
