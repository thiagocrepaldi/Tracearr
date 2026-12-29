import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../db/client.js', () => ({ db: { select: vi.fn(), update: vi.fn() } }));
vi.mock('../plexGeoip.js', () => ({ lookupGeoIP: vi.fn() }));
vi.mock('../addons.js', () => ({ askAddons: vi.fn(), hasAddon: vi.fn() }));

import { askLocation, awaitsAddonLocation } from '../addonLocation.js';
import { askAddons, hasAddon } from '../addons.js';
import { lookupGeoIP } from '../plexGeoip.js';
import { resolveSessionGeo } from '../serverLocations.js';

const CABIN = { city: 'Cabin', country: 'US', lat: 28.5, lon: -81.4 };
const ask = vi.mocked(askAddons);

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(hasAddon).mockReturnValue(true);
});

describe('askLocation', () => {
  it.each(['8.8.8.8', '100.63.255.255', '100.128.0.1', '::ffff:8.8.8.8', '2001:4860::8888', ''])(
    'never asks about %s',
    async (ip) => {
      expect(await askLocation(ip)).toBeNull();
      expect(ask).not.toHaveBeenCalled();
    }
  );

  it('asks nothing without an add-on', async () => {
    vi.mocked(hasAddon).mockReturnValue(false);
    expect(await askLocation('100.64.0.2')).toBeNull();
    expect(ask).not.toHaveBeenCalled();
  });

  it('asks once per address, and strips the IPv6 prefix', async () => {
    ask.mockResolvedValue({ ip: '203.0.113.7' });
    expect(await askLocation('::ffff:100.64.0.3')).toEqual({ ip: '203.0.113.7' });
    expect(await askLocation('100.64.0.3')).toEqual({ ip: '203.0.113.7' });
    expect(ask).toHaveBeenCalledTimes(1);
    expect(ask.mock.calls[0]?.[1]).toEqual({ ip: '100.64.0.3' });
  });

  it('accepts only a public address or a complete place', async () => {
    ask.mockResolvedValue(null);
    await askLocation('100.64.0.4');
    const schema = ask.mock.calls[0]?.[2];
    const ok = (answer: unknown) => schema?.safeParse(answer).success;
    expect(ok({ ip: '203.0.113.7' })).toBe(true);
    expect(ok({ place: CABIN })).toBe(true);
    expect(ok({ ip: '10.0.0.1' })).toBe(false);
    expect(ok({ ip: '100.64.0.9' })).toBe(false);
    expect(ok({ ip: 'x' })).toBe(false);
    expect(ok({ place: { country: 'US' } })).toBe(false);
  });
});

describe('resolveSessionGeo with an add-on', () => {
  it('looks up the public address it was given', async () => {
    ask.mockResolvedValue({ ip: '203.0.113.7' });
    vi.mocked(lookupGeoIP).mockResolvedValue({ city: 'Campinas' } as never);
    expect(await resolveSessionGeo('100.64.0.5', 's', true)).toEqual({
      city: 'Campinas',
      isLocal: false,
    });
    expect(lookupGeoIP).toHaveBeenCalledWith('203.0.113.7', true);
  });

  it('uses a place as it is, and counts it as local', async () => {
    ask.mockResolvedValue({ place: CABIN });
    expect(await resolveSessionGeo('10.1.0.5', 's', true)).toMatchObject({
      city: 'Cabin',
      countryCode: 'US',
      isLocal: true,
    });
    expect(lookupGeoIP).not.toHaveBeenCalled();
  });

  it('goes on as before when nobody knows', async () => {
    ask.mockResolvedValue(null);
    vi.mocked(lookupGeoIP).mockResolvedValue({ city: null } as never);
    expect(await resolveSessionGeo('100.64.0.6', 's', false)).toEqual({
      city: null,
      isLocal: false,
    });
    expect(lookupGeoIP).toHaveBeenCalledWith('100.64.0.6', false);
  });
});

describe('awaitsAddonLocation', () => {
  const row = (ipAddress: string | null, geoCountry: string | null, geoLat: number | null = null) =>
    awaitsAddonLocation({ ipAddress, geoCountry, geoLat });

  it('asks again only for unplaced private plays', () => {
    expect(row('100.64.0.7', null)).toBe(true);
    expect(row('10.1.0.7', 'Local Network')).toBe(true);
    expect(row('100.64.0.7', 'BR', -22.9)).toBe(false);
    expect(row('100.64.0.7', 'Relayed')).toBe(false);
    expect(row('8.8.8.8', null)).toBe(false);
    expect(row(null, null)).toBe(false);
    vi.mocked(hasAddon).mockReturnValue(false);
    expect(row('100.64.0.7', null)).toBe(false);
  });
});
