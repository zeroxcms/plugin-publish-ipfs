# plugin-publish-ipfs

The publish to IPFS plugin for the Worker CMS (0xCMS): every published page is
pinned to IPFS as a JSON snapshot, and un-publishing unpins it. Deploys as a
standalone Cloudflare Worker (`cms-plugin-publish-ipfs`) that the CMS calls
over the authenticated publish-target URL transport.

Workers can't run an IPFS node, so the plugin uses the
[Pinata](https://pinata.cloud) pinning API. The provider is isolated in two
small functions (`pinJson` / `unpin` in `src/index.ts`) — swap them out for
web3.storage, Filebase, or any other pinning service without touching the rest.

## How it works

The plugin declares `trustLevel: "server-only"` and `publishTarget: true` in its manifest, so the CMS sends it
the full page snapshot on every publish:

| Route | Action |
|-------|--------|
| `GET /__plugin/manifest` | Returns the manifest (`publishTarget: true`). |
| `POST /__plugin/publish/page` | Pins `{ page, tags, publishedAt }` to IPFS, stores `uuid → CID` in KV, unpins the page's previous CID. Responds `{ cid }`. |
| `POST /__plugin/publish/remove` | Looks up the page's CID in KV, unpins it, deletes the mapping. |

Publish calls are awaited by the CMS — if Pinata is down, the editor shows
`Page published, but these targets failed: plugin:publish-ipfs` while the other
targets (d1, r2, …) keep their copies.

Pinned snapshots are immutable: each publish creates a new CID and unpins the
old one. `remove-tag` is deliberately not implemented (the CMS ignores the 404);
tag changes land with the page's next publish.

## Deploy + wire into the CMS

```bash
npm install

# uuid → CID mapping store; paste the printed id into wrangler.toml
npx wrangler kv namespace create PIN_INDEX

npx wrangler secret put PLUGIN_SECRET   # this plugin's dedicated CMS secret
npx wrangler secret put PINATA_JWT      # Pinata API key (JWT) with pinning scope
npx wrangler deploy
```

Then register the deployed HTTPS Worker URL under **Admin → Plugins → Register
plugin**, configure this plugin's dedicated shared secret, and leave the plugin
enabled. No CMS service binding, `PLUGINS` variable, or `PUBLISH_TARGETS` change
is needed — publish targets are discovered from the registered manifest.
Publish a page and watch the pin
land:

```bash
npx wrangler tail cms-plugin-publish-ipfs
# [publish-ipfs] pinned hello → https://ipfs.io/ipfs/bafk...
```

## Self-host next to the CMS (workerd)

For a self-hosted CMS, running the plugin on the same server removes the
internet round trip on every `/__cms/*` call. [`scripts/build-workerd.mjs`](scripts/build-workerd.mjs)
bundles the worker and writes a standalone `config.capnp` from
[`wrangler.selfhost.toml`](wrangler.selfhost.toml) (Node and Miniflare run only
while building; add `--no-bundle` to reuse the last bundle), and
[`scripts/workerd.sh`](scripts/workerd.sh) keeps plain workerd running.

```bash
npm ci
npm run selfhost:build   # bundle + write config.capnp (private, gitignored)
npm run selfhost         # serve on 127.0.0.1:8814, cron socket on 127.0.0.1:8815
```

`HOST`, `PORT` and `CRON_PORT` go in `.env`; secrets (`PLUGIN_SECRET` and `PINATA_JWT`) in `.dev.vars`.
Regenerate with `npm run selfhost:build` after any code, config or secret change,
then restart (or `kill -USR2` the script to restart workerd in place). Local
state lives in `.wrangler/state/v3`; back it up.

1. **Reach the plugin from the CMS.** Register it in Admin → Plugins as
   `http://localhost:8814` (and add `localhost:8814=host.docker.internal:8814`
   to the CMS's `LOCAL_PLUGIN_ROUTES`, with `HOST=172.17.0.1` in `.env`), or
   serve it behind HTTPS on a public hostname.
2. **Set secrets.** Put `PLUGIN_SECRET` and `PINATA_JWT` in `.dev.vars` before running `npm run selfhost:build`.
3. **Call the CMS directly.** Put the CMS's public origin and its local
   listening address in `.env`, then regenerate:

   ```bash
   CMS_ORIGIN=https://cms.example.com
   CMS_LOCAL_ADDRESS=127.0.0.1:8787
   ```

   Calls to that origin then go straight to the local port with
   `CF-Connecting-IP: 127.0.0.1`.
4. **Keep it running**, for example with systemd:

   ```ini
   [Service]
   WorkingDirectory=/var/www/worker-cms-plugins/publish-ipfs
   EnvironmentFile=/var/www/worker-cms-plugins/publish-ipfs/.env
   Environment=CRON_SECONDS=0
   ExecStart=/var/www/worker-cms-plugins/publish-ipfs/scripts/workerd.sh
   Restart=always
   ```

Differences from Cloudflare:

- **`PIN_INDEX` KV** persists on disk in `.wrangler/state/v3`; back it up so unpublish can unpin previously pinned CIDs.
- **Outbound fetches reach public addresses only**, apart from the `CMS_LOCAL_ADDRESS` route.
