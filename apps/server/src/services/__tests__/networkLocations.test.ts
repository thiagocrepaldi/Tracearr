import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../db/client.js', () => ({ db: { update: vi.fn() } }));

import { lookupPublicAddress, networkFor, parseNetworkLocations } from '../networkLocations.js';

const CONFIG = JSON.stringify([
  { cidr: '100.64.0.0/10', lookup: 'http://tailscale:9933' },
  { cidr: '100.64.0.0/16', lookup: 'http://headscale:9933' },
  { cidr: '10.1.0.0/24', place: { city: 'Cabin', country: 'US', lat: 28.5, lon: -81.4 } },
]);

afterEach(() => vi.unstubAllGlobals());

describe('parseNetworkLocations', () => {
  it('is empty without a setting', () => {
    expect(parseNetworkLocations(undefined)).toEqual([]);
  });

  it.each(['{', '[{"cidr":"10.0.0.0/8"}]', '[{"cidr":"10.0.0.0/99","lookup":"http://x"}]'])(
    'ignores an invalid setting: %s',
    (raw) => {
      vi.spyOn(console, 'error').mockImplementation(() => undefined);
      expect(parseNetworkLocations(raw)).toEqual([]);
    }
  );
});

describe('networkFor', () => {
  const all = parseNetworkLocations(CONFIG);

  it.each([
    ['100.64.0.9', '100.64.0.0/16'],
    ['100.117.8.105', '100.64.0.0/10'],
    ['::ffff:10.1.0.7', '10.1.0.0/24'],
    ['8.8.8.8', undefined],
    ['fd7a::1', undefined],
    ['', undefined],
    [undefined, undefined],
  ])('%s belongs to %s', (ip, cidr) => {
    expect(networkFor(ip, all)?.cidr).toBe(cidr);
  });
});

describe('lookupPublicAddress', () => {
  const answer = (body: unknown, ok = true) => {
    const mock = vi.fn().mockResolvedValue({ ok, json: () => Promise.resolve(body) });
    vi.stubGlobal('fetch', mock);
    return mock;
  };

  it('returns the address and remembers it', async () => {
    const mock = answer({ ip: '203.0.113.7' });
    expect(await lookupPublicAddress('http://a', '100.64.0.1')).toBe('203.0.113.7');
    expect(await lookupPublicAddress('http://a', '100.64.0.1')).toBe('203.0.113.7');
    expect(mock).toHaveBeenCalledTimes(1);
    expect(mock.mock.calls[0]?.[0]).toBe('http://a/public/100.64.0.1');
  });

  it('does not guess when the service does not know, fails or answers nonsense', async () => {
    answer({ ip: null });
    expect(await lookupPublicAddress('http://b', '100.64.0.1')).toBeNull();
    answer({}, false);
    expect(await lookupPublicAddress('http://c', '100.64.0.1')).toBeNull();
    answer({ ip: 'x' });
    expect(await lookupPublicAddress('http://d', '100.64.0.1')).toBeNull();
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('down')));
    expect(await lookupPublicAddress('http://e', '100.64.0.1')).toBeNull();
  });
});
