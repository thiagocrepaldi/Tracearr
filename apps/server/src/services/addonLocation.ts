/**
 * The "location" hook: where is a viewer whose address no location database knows?
 *
 * Only private addresses and 100.64.0.0/10 (carrier-grade NAT, overlay networks) are asked about; public ones never leave Tracearr.
 * Question: {"ip": "100.64.0.9"}. Answers:
 * - {"ip": "203.0.113.7"}: the public address behind it. It goes through the normal GeoIP lookup.
 * - {"place": {"city": "Cabin", "country": "US", "lat": 28.5, "lon": -81.4}}: a known place, counted as local.
 * - {}: unknown.
 */
import { BlockList, isIPv4 } from 'node:net';
import { and, isNull } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../db/client.js';
import { sessions } from '../db/schema.js';
import { sessionRowById } from '../db/sessions/row.js';
import { askAddons, hasAddon } from './addons.js';
import { geoipService, type GeoLocation } from './geoip.js';

const shared = new BlockList();
shared.addSubnet('100.64.0.0', 10, 'ipv4');

const plain = (ip: string) => (ip.startsWith('::ffff:') ? ip.slice(7) : ip);

function isPublic(ip: string): boolean {
  const address = plain(ip);
  return !geoipService.isPrivateIP(address) && !(isIPv4(address) && shared.check(address, 'ipv4'));
}

const answerSchema = z.union([
  z.object({ ip: z.union([z.ipv4(), z.ipv6()]).refine(isPublic) }).strict(),
  z
    .object({
      place: z.object({
        city: z.string().nullish(),
        region: z.string().nullish(),
        country: z.string().length(2),
        lat: z.number().min(-90).max(90),
        lon: z.number().min(-180).max(180),
      }),
    })
    .strict(),
]);
export type AddonLocation = z.infer<typeof answerSchema>;

const CACHE_MS = 60_000;
const CACHE_MAX = 1000;
const cache = new Map<string, { answer: AddonLocation | null; until: number }>();

/** What the add-ons know about this address, or null. The same address is asked at most once a minute. */
export async function askLocation(ip: string): Promise<AddonLocation | null> {
  if (!ip || !hasAddon('location') || isPublic(ip)) return null;
  const address = plain(ip);
  const cached = cache.get(address);
  if (cached && cached.until > Date.now()) return cached.answer;
  const answer = await askAddons('location', { ip: address }, answerSchema);
  if (cache.size >= CACHE_MAX) cache.clear();
  cache.set(address, { answer, until: Date.now() + CACHE_MS });
  return answer;
}

export function placeToGeo(
  place: Extract<AddonLocation, { place: unknown }>['place']
): GeoLocation {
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

/** A running play that an add-on could not place so far: worth asking again. */
export function awaitsAddonLocation(row: {
  ipAddress: string | null;
  geoCountry: string | null;
  geoLat: number | null;
}): boolean {
  if (!row.ipAddress || !hasAddon('location') || isPublic(row.ipAddress)) return false;
  return row.geoLat === null && (!row.geoCountry || row.geoCountry === 'Local Network');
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
