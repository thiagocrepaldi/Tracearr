import Fastify, { type FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { currentAddons } from '../../services/addons.js';
import { addonRoutes } from '../addons.js';

const TOKEN = 'a-secret-only-for-add-ons';
const PAINT = { name: 'paint', version: '1.0.0', url: 'http://paint:9000', hooks: ['color'] };
let app: FastifyInstance;

async function register(payload: object, token = TOKEN, configured: string | undefined = TOKEN) {
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
  app = Fastify();
  await app.register(addonRoutes, { prefix: '/addons', token: configured });
  return app.inject({
    method: 'POST',
    url: '/addons/register',
    headers: { authorization: `Bearer ${token}` },
    payload,
  });
}

afterEach(async () => {
  vi.restoreAllMocks();
  await app.close();
});

describe('POST /addons/register', () => {
  it('refuses a wrong secret', async () => {
    expect((await register(PAINT, 'wrong')).statusCode).toBe(401);
    expect(currentAddons()).toEqual([]);
  });

  it.each(['', 'short'])('does not exist with ADDONS_TOKEN "%s"', async (configured) => {
    expect((await register(PAINT, configured, configured)).statusCode).toBe(404);
  });

  it.each([{}, { ...PAINT, url: 'file:///etc/passwd' }, { ...PAINT, hooks: ['../admin'] }])(
    'refuses what is not an add-on: %j',
    async (payload) => {
      expect((await register(payload)).statusCode).toBe(400);
      expect(currentAddons()).toEqual([]);
    }
  );

  it('registers an add-on and says when to come back', async () => {
    const response = await register(PAINT);
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ renewSeconds: 60 });
    expect(currentAddons()).toEqual([PAINT]);
  });
});
