import { describe, it, expect, vi } from 'vitest';
import { SELF, env } from 'cloudflare:test';
import { cleanOutline, cleanTime, cleanKind, dayIndex, readOutline, outlineText, MODEL, MAX_CHARS } from '../worker/outline.js';
import { signIn, BASE } from './helpers.js';
import { handleApi } from '../worker/api.js';
import { TIMEOUT_MS } from '../worker/ai.js';
import { OUTLINE_DAILY_LIMIT } from '../worker/limits.js';
import { neuronsOf, studyAiAdmin } from '../worker/allowance.js';

const OUTLINE = 'PHARM101 Principles of Pharmacology. Dr. Ada Okafor. Lectures Monday and Wednesday 9-10am in LT2. Midterm exam 20 October 2026 (30%). Essay due 1 November (20%). Final exam (50%).';

/** A stand-in for env.AI that records what it was asked. */
function fakeAi(response, markdown = { format: 'markdown', data: OUTLINE }) {
  const calls = [];
  return {
    calls,
    async toMarkdown(doc) { calls.push(['toMarkdown', doc.name, doc.blob.type]); return [markdown]; },
    async run(model, input) { calls.push(['run', model, input]); return { response }; },
  };
}

const MODEL_REPLY = {
  code: 'pharm 101', name: 'Principles of Pharmacology', instructor: 'Dr. Ada Okafor', term: '', termStart: '2026-09-07',
  classes: [
    { kind: 'Lecture', day: 'Mon', start: '9:00', end: '10:00', room: 'LT2' },
    { kind: 'Lecture', day: 'Wed', start: '9am', end: '10am', room: 'LT2' },
    { kind: 'Nap', day: 'Someday', start: '12:00' },
  ],
  officeHours: [{ day: 'Monday', start: '16:00', end: '17:00', room: 'SP 265' }, { day: 'Thu', start: '10:00', end: '11:00' }],
  assessments: [
    { title: 'Midterm exam', type: 'exam', date: '2026-10-20', weight: 30 },
    { title: 'Assignment 1', type: 'assignment', date: '', week: 7, weight: 12.5 },
    { title: 'Essay', type: 'assignment', date: '2026-11-01', weight: '20' },
    { title: 'Final exam', type: 'exam', date: 'TBA', weight: 50 },
    { title: '', type: 'exam' },
    { title: 'Participation', type: 'bonus', weight: 250 },
  ],
};

describe('cleanOutline', () => {
  it('normalises codes, times, dates and weights, and drops what cannot be used', () => {
    const o = cleanOutline(MODEL_REPLY);
    expect(o.code).toBe('PHARM101');
    expect(o.termStart).toBe('2026-09-07');
    expect(o.officeHours).toEqual([
      { weekday: 1, start: '16:00', end: '17:00', room: 'SP 265' },
      { weekday: 4, start: '10:00', end: '11:00', room: '' },
    ]);
    expect(o.assessments.find((a) => a.title === 'Assignment 1').week).toBe(7);
    expect(o.assessments.find((a) => a.title === 'Midterm exam').week).toBeNull();
    expect(cleanOutline({ ...MODEL_REPLY, termStart: 'September' }).termStart).toBe('');
    expect(o.classes).toEqual([
      { kind: 'Lecture', weekday: 1, start: '09:00', end: '10:00', room: 'LT2' },
      { kind: 'Lecture', weekday: 3, start: '09:00', end: '10:00', room: 'LT2' },
    ]);
    expect(o.assessments.map((a) => [a.title, a.type, a.date, a.weight])).toEqual([
      ['Midterm exam', 'exam', '2026-10-20', 30],
      ['Assignment 1', 'assignment', '', 12.5],
      ['Essay', 'assignment', '2026-11-01', 20],
      ['Final exam', 'exam', '', 50],
      ['Participation', 'task', '', null],
    ]);
  });

  it('shortens long course codes to eight characters', () => {
    expect(cleanOutline({ ...MODEL_REPLY, code: '420-521-VA' }).code).toBe('420521VA');
    expect(cleanOutline({ ...MODEL_REPLY, code: 'CHEM 271' }).code).toBe('CHEM271');
  });

  it('reads JSON from text, fenced text and a chat-completions reply', () => {
    const body = JSON.stringify({ code: 'A', name: 'B', classes: [], assessments: [] });
    expect(cleanOutline(body).name).toBe('B');
    expect(cleanOutline('Here it is:\n```json\n' + body + '\n```').name).toBe('B');
    expect(cleanOutline({ choices: [{ message: { content: body } }] }).name).toBe('B');
    expect(() => cleanOutline('not json')).toThrow();
    expect(() => cleanOutline(null)).toThrow();
  });

  it('reads the times people write', () => {
    expect(cleanTime('0900')).toBe('09:00');
    expect(cleanTime('2pm')).toBe('14:00');
    expect(cleanTime('12am')).toBe('00:00');
    expect(cleanTime('14.30')).toBe('14:30');
    expect(cleanTime('25:00')).toBe('');
    expect(cleanTime('noon')).toBe('');
  });
});

describe('days and kinds as models write them', () => {
  it('reads a weekday in any case, and the short forms of Tuesday and Thursday', () => {
    expect(['TUE', 'THU', 'monday', 'Th', 'Thu', 'R', 'Tu', 'tu', 'th', 'r', 'FRI', 'sunday'].map(dayIndex))
      .toEqual([2, 4, 1, 4, 4, 4, 2, 2, 4, 4, 5, 0]);
    expect(['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su', 'MO', 'we', ' fr '].map(dayIndex))
      .toEqual([1, 2, 3, 4, 5, 6, 0, 1, 3, 5]);
    expect(['', 'X', 'Someday', null].map(dayIndex)).toEqual([-1, -1, -1, -1]);
  });

  it('reads a tutorial only at the start of a word', () => {
    expect(cleanKind('Lecture at the Institute')).toBe('Lecture');
    expect(cleanKind('Tut')).toBe('Tutorial');
    expect(cleanKind('TUT')).toBe('Tutorial');
    expect(cleanKind('Tutorial group')).toBe('Tutorial');
    expect(cleanKind('TD')).toBe('Tutorial');
    expect(cleanKind('Discussion')).toBe('Tutorial');
  });
});

describe('readOutline', () => {
  it('refuses a picture before any model or read: toMarkdown would describe it with a model', async () => {
    const ai = fakeAi(MODEL_REPLY);
    const claim = vi.fn();
    await expect(readOutline(ai, { bytes: new Uint8Array(400), type: 'image/png', name: 'x.png', today: '2026-09-23', claim }))
      .rejects.toMatchObject({ status: 415, body: { error: 'image_unsupported' } });
    expect(ai.calls).toEqual([]);
    expect(claim).not.toHaveBeenCalled();
  });

  it('sends the text tidied', async () => {
    const ai = fakeAi(MODEL_REPLY);
    const text = ['### Page 1', 'PHARM 101 header', OUTLINE, 'Page 1 of 3', '### Page 2', 'PHARM 101 header', 'More', 'Page 2 of 3', '### Page 3', 'PHARM 101 header', 'End', 'Page 3 of 3'].join('\n');
    await readOutline(ai, { bytes: new TextEncoder().encode(text), type: 'text/plain', today: '2026-09-23' });
    const sent = ai.calls[0][2].messages[1].content;
    expect(sent.match(/PHARM 101 header/g)).toHaveLength(1);
    expect(sent).not.toContain('Page 2 of 3');
  });

  it('tells the model the semesters and course codes, and drops dates far from today', async () => {
    const ai = fakeAi({ ...MODEL_REPLY, assessments: [{ title: 'Midterm exam', type: 'exam', date: '2016-10-20', weight: 30 }, { title: 'Final', type: 'exam', date: '2026-12-15', weight: 50 }] });
    const out = await readOutline(ai, { bytes: new TextEncoder().encode(OUTLINE), type: 'text/plain', today: '2026-09-23', terms: ['Fall 2026', 'Winter 2027'], codes: ['PHARM101'] });
    const user = ai.calls[0][2].messages[1].content;
    expect(user).toContain('"Fall 2026", "Winter 2027"');
    expect(user).toContain('the codes PHARM101');
    expect(out.assessments.map((a) => [a.title, a.date])).toEqual([['Midterm exam', ''], ['Final', '2026-12-15']]);
  });

  it('converts a PDF with toMarkdown and extracts with the JSON schema', async () => {
    const ai = fakeAi(MODEL_REPLY);
    const out = await readOutline(ai, { bytes: new Uint8Array([37, 80, 68, 70]), type: 'application/pdf', name: 'pharm.pdf', today: '2026-09-23', termStart: '2026-09-07' });
    expect(ai.calls[0]).toEqual(['toMarkdown', 'pharm.pdf', 'application/pdf']);
    const [, model, input] = ai.calls[1];
    expect(model).toBe(MODEL);
    expect(input.response_format).toBeUndefined();
    expect(input.reasoning).toBeUndefined();
    expect(input.messages[0].content).toContain('"officeHours"');
    expect(input.messages[1].content).toContain('The term started on 2026-09-07.');
    expect(input.messages[1].content).toContain(OUTLINE);
    expect(out).toMatchObject({ code: 'PHARM101', truncated: false });
  });

  it('sends plain text as it is and truncates long outlines', async () => {
    const ai = fakeAi(MODEL_REPLY);
    const long = 'x'.repeat(MAX_CHARS + 500);
    const out = await readOutline(ai, { bytes: new TextEncoder().encode(long), type: 'text/plain; charset=utf-8', today: '2026-09-23' });
    expect(ai.calls[0][0]).toBe('run');
    expect(out.truncated).toBe(true);
  });

  it('cuts a long outline at the end of a line', async () => {
    const ai = fakeAi(MODEL_REPLY);
    const lines = Array.from({ length: 600 }, (_, i) => String(i).padStart(5, '0') + ' ' + 'y'.repeat(90)).join('\n');
    const out = await readOutline(ai, { bytes: new TextEncoder().encode(lines), type: 'text/plain', today: '2026-09-23' });
    expect(out.truncated).toBe(true);
    const sent = ai.calls[0][2].messages[1].content;
    expect(sent).toMatch(/00493 y{90}$/);
    expect(sent).not.toContain('00494');
  });

  it('reports a spent daily AI allowance as its own error', async () => {
    const ai = { run: async () => { throw new Error('4006: you have used up your daily free allocation of 10,000 neurons'); } };
    await expect(readOutline(ai, { bytes: new TextEncoder().encode(OUTLINE), type: 'text/plain', today: '2026-09-23' }))
      .rejects.toMatchObject({ status: 429, body: { error: 'outline_quota' } });
    const coded = { run: async () => { throw new Error('AiError: 4006'); } };
    await expect(readOutline(coded, { bytes: new TextEncoder().encode(OUTLINE), type: 'text/plain', today: '2026-09-23' }))
      .rejects.toMatchObject({ status: 429 });
  });

  it('reports documents that cannot be converted or are empty', async () => {
    await expect(outlineText(fakeAi({}, { format: 'error', error: 'bad' }), new Uint8Array(4), 'application/pdf', 'x.pdf'))
      .rejects.toMatchObject({ status: 422 });
    await expect(readOutline(fakeAi({}), { bytes: new TextEncoder().encode('too short'), type: 'text/plain', today: '2026-09-23' }))
      .rejects.toMatchObject({ status: 422 });
  });
});

describe('the daily attempt', () => {
  it('is claimed just before the model runs, never for a file with no text', async () => {
    const claims = [];
    const claim = async () => { claims.push('claim'); };
    await expect(readOutline(fakeAi({}), { bytes: new TextEncoder().encode('too short'), type: 'text/plain', today: '2026-09-23', claim })).rejects.toMatchObject({ status: 422 });
    await expect(readOutline(fakeAi({}, { format: 'error' }), { bytes: new Uint8Array(4), type: 'application/pdf', today: '2026-09-23', claim })).rejects.toMatchObject({ status: 422 });
    expect(claims).toEqual([]);
    const ai = fakeAi(MODEL_REPLY);
    const run = ai.run;
    ai.run = async (...args) => { claims.push('run'); return run(...args); };
    await readOutline(ai, { bytes: new TextEncoder().encode(OUTLINE), type: 'text/plain', today: '2026-09-23', claim });
    expect(claims).toEqual(['claim', 'run']);
  });

  it('is not spent on an outline that cannot be read', async () => {
    const call = await signIn('outline-empty');
    await env.DB.prepare('INSERT OR REPLACE INTO request_limits (key, hits, reset_at) VALUES (?, ?, ?)')
      .bind('outline:u-outline-empty', OUTLINE_DAILY_LIMIT - 1, Date.now() + 3_600_000).run();
    const post = (body) => call('/api/outline?name=a.txt', { method: 'POST', headers: { 'content-type': 'text/plain' }, body });
    for (let i = 0; i < 3; i++) expect(await (await post('too short')).json()).toEqual({ error: 'outline_empty' });
    expect((await post(OUTLINE)).status).toBe(503);   // reaches the (absent) model, and the read is given back
    expect((await post(OUTLINE)).status).toBe(503);
    await env.DB.prepare('UPDATE request_limits SET hits = ? WHERE key = ?').bind(OUTLINE_DAILY_LIMIT, 'outline:u-outline-empty').run();
    expect((await post(OUTLINE)).status).toBe(429);
    expect((await post('too short')).status).toBe(422);
  });
});

describe('POST /api/outline', () => {
  it('needs a session', async () => {
    const res = await SELF.fetch(`${BASE}/api/outline`, { method: 'POST', headers: { 'content-type': 'text/plain' }, body: OUTLINE });
    expect(res.status).toBe(401);
  });

  it('refuses empty and oversized files', async () => {
    const call = await signIn();
    expect((await call('/api/outline', { method: 'POST', headers: { 'content-type': 'text/plain' }, body: '' })).status).toBe(400);
    const big = 'x'.repeat(5 * 1024 * 1024 + 1);
    expect((await call('/api/outline', { method: 'POST', headers: { 'content-type': 'text/plain' }, body: big })).status).toBe(413);
  });

  it('answers 503 when Workers AI is out of reach and gives the read back; stops at the daily limit', async () => {
    const call = await signIn('outline-down');
    const post = () => call('/api/outline?name=a.txt', { method: 'POST', headers: { 'content-type': 'text/plain' }, body: OUTLINE });
    const first = await post();
    expect(first.status).toBe(503);
    expect(await first.json()).toEqual({ error: 'outline_unavailable' });
    for (let i = 1; i < 12; i++) expect((await post()).status).toBe(503);
    /* three failed reads a day come back (decision Q8a); the other nine count */
    expect(await (await call('/api/ai/reads')).json()).toEqual({ left: OUTLINE_DAILY_LIMIT - 9, limit: OUTLINE_DAILY_LIMIT });
    await env.DB.prepare('UPDATE request_limits SET hits = ? WHERE key = ?').bind(OUTLINE_DAILY_LIMIT, 'outline:u-outline-down').run();
    const over = await post();
    expect(over.status).toBe(429);
    expect((await over.json()).error).toBe('outline_limit');
  });

  it('gives the read back when the model answers with nothing it could use', async () => {
    const call = await signIn('outline-unreadable');
    const url = BASE + '/api/outline?name=a.txt';
    const req = new Request(url, { method: 'POST', headers: { cookie: call.cookie, 'content-type': 'text/plain' }, body: OUTLINE });
    const res = await handleApi(req, { ...env, AI: fakeAi('I could not find a course in this.') }, new URL(url));
    expect(res.status).toBe(502);
    expect(await res.json()).toEqual({ error: 'outline_unreadable' });
    expect(await (await call('/api/ai/reads')).json()).toEqual({ left: OUTLINE_DAILY_LIMIT, limit: OUTLINE_DAILY_LIMIT });
    const row = await env.DB.prepare("SELECT message FROM error_log WHERE user_id = 'u-outline-unreadable'").first();
    expect(row.message).toMatch(/^outline_unreadable · outline · .* · read given back/);
  });

  it('counts a read\'s neurons toward the day\'s ceiling, and is refused at it as ai_busy', async () => {
    const meta = (key, value) => env.DB.prepare('INSERT INTO app_meta (key, value, updated_at) VALUES (?1, ?2, 1) ON CONFLICT (key) DO UPDATE SET value = ?2').bind(key, value).run();
    await env.DB.prepare("DELETE FROM app_meta WHERE key GLOB 'studyai_*'").run();
    try {
      const call = await signIn('outline-neurons');
      const url = BASE + '/api/outline?name=a.txt';
      const send = (AI) => handleApi(new Request(url, { method: 'POST', headers: { cookie: call.cookie, 'content-type': 'text/plain' }, body: OUTLINE }), { ...env, AI }, new URL(url));
      const ai = fakeAi(MODEL_REPLY);
      const run = ai.run; ai.run = async (...a) => ({ ...await run(...a), usage: { prompt_tokens: 1311, completion_tokens: 1576 } });
      expect((await send(ai)).status).toBe(200);
      const spent = neuronsOf(MODEL, { prompt_tokens: 1311, completion_tokens: 1576 });
      expect((await studyAiAdmin(env.DB)).today).toMatchObject({ neurons: spent, generations: 0, byKind: { reads: spent } });
      await meta('studyai_caps', JSON.stringify({ perUser: 3, extraMax: 2, ceiling: spent }));
      const busy = await send(fakeAi(MODEL_REPLY));
      expect(busy.status).toBe(429);
      expect(await busy.json()).toEqual({ error: 'ai_busy' });
      expect(await (await call('/api/ai/reads')).json()).toEqual({ left: OUTLINE_DAILY_LIMIT - 1, limit: OUTLINE_DAILY_LIMIT });
    } finally {
      await env.DB.prepare("DELETE FROM app_meta WHERE key GLOB 'studyai_*'").run();
    }
  });

  it('a read that answered stays answered when writing its usage fails', async () => {
    const call = await signIn('outline-usage-down');
    /* env.DB, except that the day's usage cannot be written */
    const DB = new Proxy(env.DB, { get: (db, k) => (k === 'prepare'
      ? (sql) => { if (sql.includes("'byKind'")) throw new Error('D1 is down'); return db.prepare(sql); }
      : typeof db[k] === 'function' ? db[k].bind(db) : db[k]) });
    const ai = fakeAi(MODEL_REPLY);
    const run = ai.run; ai.run = async (...a) => ({ ...await run(...a), usage: { prompt_tokens: 1311, completion_tokens: 1576 } });
    const url = BASE + '/api/outline?name=a.txt';
    const res = await handleApi(new Request(url, { method: 'POST', headers: { cookie: call.cookie, 'content-type': 'text/plain' }, body: OUTLINE }), { ...env, DB, AI: ai }, new URL(url));
    expect(res.status).toBe(200);
    expect((await res.json()).code).toBe('PHARM101');
    expect(await env.DB.prepare("SELECT count(*) AS n FROM error_log WHERE user_id = 'u-outline-usage-down'").first()).toEqual({ n: 0 });
  });

  it('puts every failed read in the error log with its code, the expected ones too', async () => {
    const call = await signIn('outline-log');
    await call('/api/outline?name=a.txt', { method: 'POST', headers: { 'content-type': 'text/plain' }, body: 'too short' });
    await call('/api/outline?name=a.txt', { method: 'POST', headers: { 'content-type': 'text/plain' }, body: OUTLINE });
    const { results } = await env.DB.prepare("SELECT status, route, message FROM error_log WHERE user_id = 'u-outline-log' ORDER BY at, id").all();
    expect(results.map((r) => [r.status, r.route])).toEqual([[422, '/api/outline'], [503, '/api/outline']]);
    expect(results[0].message).toMatch(/^outline_empty · outline · text\/plain 9 bytes · \d+ ms$/);
    expect(results[1].message).toMatch(/^outline_unavailable · outline · text\/plain \d+ bytes · \d+ ms · read given back · /);
  });
});

describe('one deadline for the whole read', () => {
  it('gives the model only what the conversion left of it', async () => {
    /* on a fake clock: a wall-clock bound fails on a busy machine */
    vi.useFakeTimers();
    try {
      const ai = fakeAi(MODEL_REPLY);
      ai.toMarkdown = () => new Promise((ok) => setTimeout(() => ok([{ format: 'markdown', data: OUTLINE }]), 80));
      ai.run = () => new Promise(() => {});
      let err;
      readOutline(ai, { bytes: new Uint8Array(4), type: 'application/pdf', today: '2026-09-23', deadline: Date.now() + 150 }).catch((e) => { err = e; });
      await vi.advanceTimersByTimeAsync(149);
      expect(err).toBeUndefined();
      await vi.advanceTimersByTimeAsync(1);
      expect(err).toMatchObject({ status: 504, body: { error: 'ai_timeout' } });
    } finally {
      vi.useRealTimers();
    }
  });

  it('starts the deadline once the upload is in, so a slow upload does not time the model out (audit S4)', async () => {
    const call = await signIn('outline-slow');
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      const bytes = new TextEncoder().encode(OUTLINE);
      let sent = false;
      /* the upload arrives after more than the whole deadline has gone by */
      const body = new ReadableStream({ pull(c) { if (sent) { c.close(); return; } vi.setSystemTime(Date.now() + TIMEOUT_MS + 1000); c.enqueue(bytes); sent = true; } }, { highWaterMark: 0 });
      const url = BASE + '/api/outline?name=a.txt';
      const req = new Request(url, { method: 'POST', headers: { cookie: call.cookie, 'content-type': 'text/plain' }, body, duplex: 'half' });
      const res = await handleApi(req, { ...env, AI: fakeAi(MODEL_REPLY) }, new URL(url));
      expect(res.status).toBe(200);
    } finally {
      vi.useRealTimers();
    }
  });

  it('claims no read when the conversion used it all up', async () => {
    const claim = vi.fn();
    const ai = fakeAi(MODEL_REPLY);
    ai.toMarkdown = () => new Promise((ok) => setTimeout(() => ok([{ format: 'markdown', data: OUTLINE }]), 40));
    await expect(readOutline(ai, { bytes: new Uint8Array(4), type: 'application/pdf', today: '2026-09-23', claim, deadline: Date.now() + 20 }))
      .rejects.toMatchObject({ status: 504, body: { error: 'ai_timeout' } });
    expect(claim).not.toHaveBeenCalled();
    expect(ai.calls.some((c) => c[0] === 'run')).toBe(false);
  });
});
