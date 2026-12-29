// Add-on for Tracearr: where is a private address? Node standard library only. What, why, how: README.md.
//
// POST /location {"ip": "100.64.0.9"} -> {"ip": "<public address>"}, {"place": {...}} or {} (unknown). GET /healthz.
// Env: NETWORKS (the list, default /config/network-locations.json), HOST (default 127.0.0.1), PORT (default 9934).
// To register itself (docs/addons.md): TRACEARR_URL, ADDONS_TOKEN, ADDON_URL (where Tracearr reaches it, default http://127.0.0.1:<PORT>).
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { BlockList, isIP } from 'node:net';
import { pathToFileURL } from 'node:url';

/** The networks, the most specific one first. Throws when an entry is wrong: better no start than wrong places. */
export function load(text) {
  return JSON.parse(text)
    .map((entry) => {
      const [address, bits] = entry.cidr.split('/');
      if ('place' in entry === 'lookup' in entry)
        throw new Error(`${entry.cidr}: exactly one of place and lookup`);
      const family = `ipv${isIP(address)}`;
      const list = new BlockList();
      list.addSubnet(address, Number(bits), family);
      return { ...entry, bits: Number(bits), family, has: (ip) => list.check(ip, family) };
    })
    .sort((a, b) => b.bits - a.bits);
}

/** The service next to a tailscaled knows the public address of a device: GET <lookup>/public/<ip> -> {"ip": "..." or null}. */
export async function ask(base, ip) {
  const r = await fetch(`${base}/public/${ip}`, { signal: AbortSignal.timeout(1500) }); // Tracearr waits 2 seconds
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return (await r.json()).ip;
}

export async function locate(networks, address, asking = ask) {
  const ip = String(address).replace(/^::ffff:/, '');
  if (!isIP(ip)) throw new TypeError('not an address');
  const network = networks.find((n) => n.family === `ipv${isIP(ip)}` && n.has(ip));
  if (!network) return {};
  if (network.place) return { place: network.place };
  const found = await asking(network.lookup, ip);
  return found ? { ip: found } : {};
}

async function handle(networks, req, res) {
  const reply = (code, body) => {
    res.writeHead(code, { 'content-type': 'application/json' }).end(JSON.stringify(body));
  };
  if (req.method === 'GET' && req.url === '/healthz') return reply(200, { ok: true });
  if (req.method !== 'POST' || req.url !== '/location') return reply(404, {});
  let question;
  try {
    let body = '';
    for await (const chunk of req) {
      body += chunk;
      if (body.length > 4096) throw new TypeError('too long');
    }
    question = JSON.parse(body).ip;
    if (typeof question !== 'string' || !isIP(question)) throw new TypeError('not an address');
  } catch {
    return reply(400, { error: 'expected {"ip": "<address>"}' });
  }
  try {
    reply(200, await locate(networks, question));
  } catch (error) {
    console.warn(`lookup failed: ${error.name}`); // no addresses of people in the logs
    reply(503, { error: 'lookup failed' });
  }
}

export function serve(networks) {
  return createServer((req, res) => {
    void handle(networks, req, res);
  });
}

/** Tells Tracearr that this add-on exists. Returns the problem, or null when it worked. */
export async function register(tracearr, token, url) {
  try {
    const r = await fetch(`${tracearr.replace(/\/$/, '')}/api/v1/addons/register`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'tailscale-location', url, hooks: ['location'] }),
      signal: AbortSignal.timeout(5000),
    });
    return r.ok ? null : `HTTP ${r.status}`;
  } catch (error) {
    return error.cause?.code ?? error.name;
  }
}

/** Registers now and then every minute, sooner while it does not work. Logs only what changed. */
async function keepRegistered(tracearr, token, url, before) {
  const problem = await register(tracearr, token, url);
  if (problem !== before) console.log(problem ? `not registered: ${problem}` : 'registered');
  setTimeout(() => void keepRegistered(tracearr, token, url, problem), problem ? 5000 : 60_000);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const {
    NETWORKS = '/config/network-locations.json',
    HOST = '127.0.0.1',
    PORT = '9934',
  } = process.env;
  const networks = load(readFileSync(NETWORKS, 'utf8'));
  serve(networks).listen(Number(PORT), HOST, () => console.log(`${networks.length} networks`));
  const { TRACEARR_URL, ADDONS_TOKEN, ADDON_URL = `http://127.0.0.1:${PORT}` } = process.env;
  if (TRACEARR_URL && ADDONS_TOKEN) void keepRegistered(TRACEARR_URL, ADDONS_TOKEN, ADDON_URL);
  process.on('SIGTERM', () => process.exit(0));
}
