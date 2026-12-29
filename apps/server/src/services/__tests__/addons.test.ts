import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { askAddons, currentAddons, hasAddon, parseAddons, registerAddon } from '../addons.js';

const ANSWER = z.object({ color: z.string() }).strict();
let server: Server;
let asked: { method?: string; url?: string; body: string }[] = [];
let answers: Record<string, () => { status?: number; body: string }> = {};
let base = '';

beforeEach(async () => {
  asked = [];
  answers = {};
  server = createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => (body += chunk));
    req.on('end', () => {
      asked.push({ method: req.method, url: req.url, body });
      const answer = answers[req.url ?? '']?.() ?? { status: 404, body: '{}' };
      res.writeHead(answer.status ?? 200, { location: '/b/color' }).end(answer.body);
    });
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterEach(() => {
  vi.restoreAllMocks();
  server.closeAllConnections();
  server.close();
});

const addon = (name: string) => ({ name, url: `${base}/${name}`, hooks: ['color'] });

describe('parseAddons', () => {
  it('is empty without a setting', () => {
    expect(parseAddons(undefined)).toEqual([]);
    expect(hasAddon('color', [])).toBe(false);
  });

  it.each([
    '{',
    '[{"name":"a","url":"http://x"}]',
    '[{"name":"a","url":"file:///etc/passwd","hooks":["color"]}]',
    '[{"name":"a","url":"http://x","hooks":["../admin"]}]',
  ])('ignores an invalid setting: %s', (raw) => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    expect(parseAddons(raw)).toEqual([]);
  });
});

describe('askAddons', () => {
  it('posts the question to the hook and returns the answer', async () => {
    answers['/a/color'] = () => ({ body: '{"color":"blue"}' });
    expect(await askAddons('color', { secret: 'abc' }, ANSWER, [addon('a')])).toEqual({
      color: 'blue',
    });
    expect(asked).toEqual([{ method: 'POST', url: '/a/color', body: '{"secret":"abc"}' }]);
  });

  it('asks the next add-on when the first one does not know', async () => {
    answers['/a/color'] = () => ({ body: '{}' });
    answers['/b/color'] = () => ({ body: '{"color":"blue"}' });
    expect(await askAddons('color', {}, ANSWER, [addon('a'), addon('b')])).toEqual({
      color: 'blue',
    });
  });

  it.each([
    ['an error', { status: 500, body: '{"color":"blue"}' }],
    ['something that is not JSON', { body: 'hello' }],
    ['an unexpected answer', { body: '{"size":"X"}' }],
    ['null', { body: 'null' }],
    ['a redirect', { status: 302, body: '' }],
  ])('counts %s as unknown, without logging the question', async (_what, answer) => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    answers['/a/color'] = () => answer;
    expect(await askAddons('color', { secret: 'abc' }, ANSWER, [addon('a')])).toBeNull();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0])).not.toContain('abc');
  });

  it('counts an add-on that is down as unknown', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const down = { name: 'down', url: 'http://127.0.0.1:1', hooks: ['color'] };
    expect(await askAddons('color', {}, ANSWER, [down])).toBeNull();
  });
});

describe('registerAddon', () => {
  it('keeps an add-on while it registers, and forgets it afterwards', () => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    vi.useFakeTimers();
    try {
      const paint = { name: 'paint', url: 'http://paint', hooks: ['color'] };
      expect(hasAddon('color')).toBe(false);
      expect(registerAddon(paint)).toBe(true);
      vi.advanceTimersByTime(120_000);
      expect(registerAddon({ ...paint, url: 'http://moved' })).toBe(true);
      vi.advanceTimersByTime(120_000);
      expect(currentAddons()).toEqual([{ ...paint, url: 'http://moved' }]);
      vi.advanceTimersByTime(61_000);
      expect(hasAddon('color')).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });
});
