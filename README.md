# plugin-publish-ipfs

The publish to IPFS plugin for the Worker CMS (0xCMS): every published page is
pinned to IPFS as a JSON snapshot, and un-publishing unpins it. Deploys as a
standalone Cloudflare Worker (`cms-plugin-publish-ipfs`) that the CMS calls
over a service binding.

Workers can't run an IPFS node, so the plugin uses the
[Pinata](https://pinata.cloud) pinning API. The provider is isolated in two
small functions (`pinJson` / `unpin` in `src/index.ts`) — swap them out for
web3.storage, Filebase, or any other pinning service without touching the rest.

## How it works

The plugin declares `publishTarget: true` in its manifest, so the CMS sends it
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

npx wrangler secret put PLUGIN_SECRET   # same value as the CMS PLUGIN_SECRET
npx wrangler secret put PINATA_JWT      # Pinata API key (JWT) with pinning scope
npx wrangler deploy
```

Then, in the CMS `wrangler.toml`:

```toml
[[services]]
binding = "PLUGIN_PUBLISH_IPFS"
service = "cms-plugin-publish-ipfs"

[vars]
PLUGINS = "PLUGIN_PUBLISH_IPFS"   # comma-separate if you run several plugins
```

Redeploy the CMS. No `PUBLISH_TARGETS` change is needed — plugin publish
targets are discovered from the manifest. Publish a page and watch the pin
land:

```bash
npx wrangler tail cms-plugin-publish-ipfs
# [publish-ipfs] pinned hello → https://ipfs.io/ipfs/bafk...
```
