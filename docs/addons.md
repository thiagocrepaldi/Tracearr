# Add-ons

An add-on is a small web service that you run. Tracearr asks it a question over HTTP and uses the answer. It can be written in any language, and none of its code runs inside Tracearr.

## Set up

There are two ways to connect an add-on. Without them, nothing is ever asked.

### The add-on registers itself

Give Tracearr and your add-ons the same secret, `ADDONS_TOKEN` (at least 16 characters, for example from `openssl rand -hex 32`). It is used for nothing else. An add-on then introduces itself when it starts:

```http
POST /api/v1/addons/register
Authorization: Bearer <ADDONS_TOKEN>
Content-Type: application/json

{"name": "my-addon", "version": "1.0.0", "url": "http://my-addon:9000", "hooks": ["color"]}
```

Tracearr answers `{"renewSeconds": 60}`, and the add-on registers again after that many seconds. When it stops, Tracearr forgets it after 3 minutes. When Tracearr restarts, the add-ons come back by themselves.

This suits GitOps: deploying an add-on connects it, and removing it from git disconnects it. Nothing has to be changed in Tracearr.

| Status | Meaning                                                 |
| ------ | ------------------------------------------------------- |
| `200`  | registered                                              |
| `400`  | the description is not valid                            |
| `401`  | wrong secret                                            |
| `404`  | `ADDONS_TOKEN` is missing or too short in Tracearr      |
| `409`  | the name is taken by `ADDONS`, or there are 100 add-ons |

### A fixed list

List your add-ons in `ADDONS`, then restart Tracearr. A name in this list wins over an add-on that registers itself with the same name.

```json
[{ "name": "my-addon", "url": "http://my-addon:9000", "hooks": ["color"] }]
```

If the list is not valid, Tracearr logs an error, ignores the whole list and starts normally.

### How an add-on describes itself

| Field     | Meaning                                                                              |
| --------- | ------------------------------------------------------------------------------------ |
| `name`    | shown in the logs, unique                                                            |
| `version` | optional, shown in the logs                                                          |
| `url`     | where Tracearr reaches the add-on, `http` or `https`                                 |
| `hooks`   | the questions this add-on answers: lowercase letters, digits and dashes in each name |

## The interface

A hook is a named question. For each hook, Tracearr sends `POST <url>/<hook>` with a JSON body. `color` is a made-up hook:

```http
POST /color
{"item": "sky"}
```

| The add-on answers                              | Tracearr                               |
| ----------------------------------------------- | -------------------------------------- |
| what the hook expects, e.g. `{"color": "blue"}` | uses it                                |
| `{}`                                            | asks the next add-on that has the hook |
| an error, a redirect, or anything unexpected    | logs a warning and asks the next one   |
| nothing for 2 seconds                           | logs a warning and asks the next one   |

When no add-on knows, Tracearr carries on as if there were none. Questions and answers are never logged.

## A complete add-on

```js
import { createServer } from 'node:http';

createServer(async (req, res) => {
  let body = '';
  for await (const chunk of req) body += chunk;
  const { item } = JSON.parse(body);
  res.end(JSON.stringify(item === 'sky' ? { color: 'blue' } : {}));
}).listen(9000);

// Register now and every minute. Tracearr may be down: then the next try works.
const { TRACEARR_URL, ADDONS_TOKEN } = process.env;
const register = () =>
  fetch(`${TRACEARR_URL}/api/v1/addons/register`, {
    method: 'POST',
    headers: { authorization: `Bearer ${ADDONS_TOKEN}`, 'content-type': 'application/json' },
    body: JSON.stringify({ name: 'my-addon', url: 'http://my-addon:9000', hooks: ['color'] }),
  }).catch((error) => console.warn(`not registered: ${error.message}`));
void register();
setInterval(register, 60_000);
```

## Adding a hook to Tracearr

Call `askAddons` where the answer is needed. It returns the first answer that fits the schema, or `null`:

```ts
const colorSchema = z.object({ color: z.string() }).strict();

const answer = await askAddons('color', { item: 'sky' }, colorSchema);
```

`hasAddon('color')` tells whether any add-on has the hook, so that work can be skipped when none does.

## Limitations

- Tracearr has no built-in hooks yet: this is the interface for them.
- Add-ons only answer questions. They cannot add pages, settings or notifications.
- Who has `ADDONS_TOKEN` can register an add-on and receive the questions. Treat it like a password.
- Tracearr does not sign its questions, so keep add-ons on a private network.
- Registrations live in the memory of one Tracearr process. With several instances, use `ADDONS`.
- An answer that fits the schema is trusted.
- Add-ons are asked one after the other. Tracearr does not remember answers; a hook that needs that has to do it.
- The interface has no version number yet.
