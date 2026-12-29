# tailscale-location

An add-on for Tracearr that places viewers who come in through Tailscale or Headscale. Tracearr sees a private `100.x` address for them
and has no location; this service answers with the public address behind it, or with a fixed place.

## Set up

It registers itself with Tracearr (`docs/addons.md`). Give both the same `ADDONS_TOKEN`, and give the add-on:

| Setting | Meaning |
|---|---|
| `TRACEARR_URL` | where it reaches Tracearr, such as `http://tracearr:3000` |
| `ADDON_URL` | where Tracearr reaches it (default `http://127.0.0.1:<PORT>`) |
| `HOST`, `PORT` | where it listens (default `127.0.0.1`, `9934`); set both when it runs from the Tracearr image, which has its own |

Run it next to Tracearr with a list of networks (`NETWORKS`, default `/config/network-locations.json`):

```json
[
  {"cidr": "100.64.0.0/10", "lookup": "http://tailnet-address:9933"},
  {"cidr": "10.1.0.0/24", "place": {"city": "Cabin", "country": "US", "lat": 28.5, "lon": -81.4}}
]
```

```bash
node addons/tailscale-location/tailscale-location.mjs
```

The most specific network that holds the address wins:

- `place`: a fixed place.
- `lookup`: a service next to a `tailscaled`, which knows the public address its devices reported. `GET <lookup>/public/<ip>` answers
  `{"ip": "<public address>"}`, or `{"ip": null}` when it does not know.

An address that nobody knows stays unknown. It logs no addresses.
