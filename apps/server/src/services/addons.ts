/**
 * Add-ons: small web services of the operator that answer questions Tracearr cannot answer by itself.
 *
 * Tracearr learns about an add-on in one of two ways. Without them nothing is ever asked.
 * - ADDONS, a JSON list: [{"name": "my-addon", "url": "http://localhost:9000", "hooks": ["some-question"]}]
 * - The add-on registers itself with the secret ADDONS_TOKEN (routes/addons.ts), and again every minute. One that
 *   stops doing so is forgotten. Registrations are kept in memory: after a restart the add-ons come back by themselves.
 *
 * A hook is a named question. For every hook an add-on lists, Tracearr sends POST <url>/<hook> with a JSON body and reads a
 * JSON answer. An empty object means "I do not know": the next add-on is asked, and after the last one Tracearr goes on as
 * if there were none. An add-on that is slow, down or answers nonsense counts as "I do not know". It can never stop Tracearr.
 *
 * The code that needs an answer calls askAddons with the name of its hook, the question and the schema of the answer.
 */
import { z } from 'zod';

export const addonSchema = z
  .object({
    name: z.string().min(1).max(64),
    version: z.string().max(64).optional(),
    url: z.url({ protocol: /^https?$/ }),
    hooks: z.array(z.string().regex(/^[a-z][a-z0-9-]*$/)).min(1),
  })
  .strict();
export type Addon = z.infer<typeof addonSchema>;

const TIMEOUT_MS = 2000;

export function parseAddons(raw: string | undefined): Addon[] {
  if (!raw?.trim()) return [];
  try {
    return z.array(addonSchema).parse(JSON.parse(raw));
  } catch (error) {
    console.error('[Addons] ADDONS is not valid, ignoring it:', error);
    return [];
  }
}

const configured = parseAddons(process.env.ADDONS);

export const RENEW_SECONDS = 60;
const FORGET_MS = 3 * RENEW_SECONDS * 1000;
const REGISTERED_MAX = 100;
const registered = new Map<string, { addon: Addon; until: number }>();

/** False when the name belongs to an add-on in ADDONS, which wins, or when there are too many. */
export function registerAddon(addon: Addon): boolean {
  forgetSilentAddons();
  const known = registered.get(addon.name);
  if (configured.some((a) => a.name === addon.name)) return false;
  if (!known && registered.size >= REGISTERED_MAX) return false;
  registered.set(addon.name, { addon, until: Date.now() + FORGET_MS });
  if (JSON.stringify(known?.addon) !== JSON.stringify(addon)) {
    const version = addon.version ? ` ${addon.version}` : '';
    console.log(`[Addons] ${addon.name}${version} registered: ${addon.hooks.join(', ')}`);
  }
  return true;
}

function forgetSilentAddons(): void {
  for (const [name, { until }] of registered) {
    if (until > Date.now()) continue;
    registered.delete(name);
    console.log(`[Addons] ${name} no longer registers, forgetting it`);
  }
}

export function currentAddons(): Addon[] {
  forgetSilentAddons();
  return [...configured, ...[...registered.values()].map((r) => r.addon)];
}

export function hasAddon(hook: string, addons: Addon[] = currentAddons()): boolean {
  return addons.some((addon) => addon.hooks.includes(hook));
}

/** The first answer that fits the schema, or null when no add-on knows. */
export async function askAddons<T>(
  hook: string,
  question: Record<string, unknown>,
  answerSchema: z.ZodType<T>,
  addons: Addon[] = currentAddons()
): Promise<T | null> {
  for (const addon of addons.filter((a) => a.hooks.includes(hook))) {
    try {
      const response = await fetch(`${addon.url.replace(/\/$/, '')}/${hook}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(question),
        redirect: 'error',
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const body: unknown = await response.json();
      if (body && typeof body === 'object' && Object.keys(body).length === 0) continue;
      return answerSchema.parse(body);
    } catch (error) {
      // Neither the question nor the answer: they can hold addresses of people.
      const reason = error instanceof z.ZodError ? 'unexpected answer' : (error as Error).message;
      console.warn(`[Addons] ${addon.name}/${hook}: ${reason}`);
    }
  }
  return null;
}
