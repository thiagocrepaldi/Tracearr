/**
 * Locations for addresses that GeoIP cannot place, declared by the operator in NETWORK_LOCATIONS.
 *
 * NETWORK_LOCATIONS is a JSON list; the most specific network that holds the address wins. An entry has either
 * - "place": a fixed location, for a network that is in one known place, or
 * - "lookup": the URL of a service that knows the public address behind an overlay address (Tailscale, Headscale).
 *   GET <lookup>/public/<ip> answers {"ip": "<public address>"}, or {"ip": null} when it does not know.
 *   The public address then goes through the normal GeoIP lookup. Unknown stays unknown: nothing is guessed.
 *
 * [{"cidr": "100.64.0.0/10", "lookup": "http://tailnet-address:9933"},
 *  {"cidr": "10.1.0.0/24", "place": {"city": "Cabin", "country": "US", "lat": 28.5, "lon": -81.4}}]
 */
import { BlockList, isIP } from 'node:net';
import { and, isNull } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../db/client.js';
import { sessions } from '../db/schema.js';
import { sessionRowById } from '../db/sessions/row.js';
import type { GeoLocation } from './geoip.js';

const placeSchema = z.object({
  city: z.string().nullish(),
  region: z.string().nullish(),
  country: z.string().length(2),
  lat: z.number().min(-90).max(90),
  lon: z.number().min(-180).max(180),
});
const entrySchema = z.union([
  z.object({ cidr: z.string(), place: placeSchema }).strict(),
  z.object({ cidr: z.string(), lookup: z.url() }).strict(),
]);
type Entry = z.infer<typeof entrySchema>;
export type NetworkLocation = Entry & { prefix: number; list: BlockList };

const LOOKUP_TIMEOUT_MS = 2000;
const LOOKUP_CACHE_MS = 60_000;
const LOOKUP_CACHE_MAX = 1000;

export function parseNetworkLocations(raw: string | undefined): NetworkLocation[] {
  if (!raw?.trim()) return [];
  try {
    return z
      .array(entrySchema)
      .parse(JSON.parse(raw))
      .map((entry) => {
        const [address = '', bits = ''] = entry.cidr.split('/');
        const list = new BlockList();
        list.addSubnet(address, Number(bits), 'ipv4');
        return { ...entry, prefix: Number(bits), list };
      })
      .toSorted((a, b) => b.prefix - a.prefix);
  } catch (error) {
    console.error('[NetworkLocations] NETWORK_LOCATIONS is not valid, ignoring it:', error);
    return [];
  }
}

const networks = parseNetworkLocations(process.env.NETWORK_LOCATIONS);

export function networkFor(
  ip: string | null | undefined,
  all: NetworkLocation[] = networks
): NetworkLocation | null {
  if (!ip) return null;
  const address = ip.startsWith('::ffff:') ? ip.slice(7) : ip;
  if (isIP(address) !== 4) return null;
  return all.find((n) => n.list.check(address, 'ipv4')) ?? null;
}

export function placeToGeo(place: z.infer<typeof placeSchema>): GeoLocation {
  return {
    city: place.city ?? null,
    region: place.region ?? null,
    country: place.country,
    countryCode: place.country,
    continent: null,
    postal: null,
    lat: place.lat,
    lon: place.lon,
    asnNumber: null,
    asnOrganization: null,
  };
}

const cache = new Map<string, { ip: string | null; until: number }>();

/** The public address behind an overlay address, or null when the service does not know or does not answer. */
export async function lookupPublicAddress(base: string, ip: string): Promise<string | null> {
  const address = ip.startsWith('::ffff:') ? ip.slice(7) : ip;
  const key = `${base} ${address}`;
  const cached = cache.get(key);
  if (cached && cached.until > Date.now()) return cached.ip;
  let found: string | null = null;
  try {
    const response = await fetch(`${base.replace(/\/$/, '')}/public/${address}`, {
      signal: AbortSignal.timeout(LOOKUP_TIMEOUT_MS),
    });
    const body = (response.ok ? await response.json() : null) as { ip?: unknown } | null;
    if (typeof body?.ip === 'string' && isIP(body.ip)) found = body.ip;
  } catch (error) {
    console.warn(
      `[NetworkLocations] ${base} did not answer: ${error instanceof Error ? error.message : 'unknown error'}`
    );
  }
  if (cache.size >= LOOKUP_CACHE_MAX) cache.clear();
  cache.set(key, { ip: found, until: Date.now() + LOOKUP_CACHE_MS });
  return found;
}

/** A play that started before its address could be looked up: worth asking again. */
export function awaitsLookup(row: {
  ipAddress: string | null;
  geoCountry: string | null;
}): boolean {
  const network = networkFor(row.ipAddress);
  return !row.geoCountry && network !== null && 'lookup' in network;
}

export async function saveSessionLocation(
  row: Parameters<typeof sessionRowById>[0],
  geo: GeoLocation & { isLocal: boolean }
): Promise<void> {
  await db
    .update(sessions)
    .set({
      geoCity: geo.city,
      geoRegion: geo.region,
      geoCountry: geo.countryCode ?? geo.country,
      geoContinent: geo.continent,
      geoPostal: geo.postal,
      geoLat: geo.lat,
      geoLon: geo.lon,
      geoAsnNumber: geo.asnNumber,
      geoAsnOrganization: geo.asnOrganization,
      isLocal: geo.isLocal,
    })
    .where(and(sessionRowById(row), isNull(sessions.stoppedAt)));
}
