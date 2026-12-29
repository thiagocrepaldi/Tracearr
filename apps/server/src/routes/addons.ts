/**
 * Add-ons introduce themselves here: POST /register with "Authorization: Bearer <ADDONS_TOKEN>".
 * The secret is only for this. Without ADDONS_TOKEN the route does not exist. See services/addons.ts and docs/addons.md.
 */
import { createHash, timingSafeEqual } from 'node:crypto';
import type { FastifyPluginAsync } from 'fastify';
import { addonSchema, registerAddon, RENEW_SECONDS } from '../services/addons.js';

const digest = (text: string) => createHash('sha256').update(text).digest();

export const addonRoutes: FastifyPluginAsync<{ token?: string }> = async (app, options) => {
  const token = options.token?.trim();
  if (!token) return;
  if (token.length < 16) {
    app.log.error('ADDONS_TOKEN is shorter than 16 characters: add-ons cannot register themselves');
    return;
  }
  const expected = digest(`Bearer ${token}`);

  app.post(
    '/register',
    { bodyLimit: 4096, config: { rateLimit: { max: 120, timeWindow: '1 minute' } } },
    async (request, reply) => {
      if (!timingSafeEqual(digest(request.headers.authorization ?? ''), expected)) {
        return reply.code(401).send({ error: 'Unauthorized' });
      }
      const addon = addonSchema.safeParse(request.body);
      if (!addon.success) return reply.code(400).send({ error: 'Not a valid add-on' });
      if (!registerAddon(addon.data)) {
        return reply.code(409).send({ error: 'Name taken by ADDONS, or too many add-ons' });
      }
      return { renewSeconds: RENEW_SECONDS };
    }
  );
};
