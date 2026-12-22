// ============================================================
// Worker CMS publish-target plugin — "publish-ipfs".
//
// Publishes CMS pages to IPFS via the Pinata pinning service
// (Workers cannot run an IPFS node, so a pinning API is the
// practical route — swap pinJson/unpin for web3.storage or any
// other provider if you prefer).
//
// Flow per page:
//   publish  → pin the snapshot JSON, remember uuid → CID in KV,
//              unpin the page's previous CID
//   remove   → look up the CID in KV, unpin it, forget it
//
// The CMS awaits these calls; any non-2xx response here shows up
// in the editor as a failed publish target.
// ============================================================

import { requirePluginSecret } from '@lionrockjs/worker-cms-plugin';

interface PluginEnv {
  /** This plugin's dedicated secret, configured in the CMS plugin record. */
  PLUGIN_SECRET?: string;
  /** Pinata API JWT (set via `wrangler secret put PINATA_JWT`). */
  PINATA_JWT?: string;
  /** Maps page uuid → pinned CID so un-publish can unpin. */
  PIN_INDEX: KVNamespace;
  /** Optional gateway host used only for the logged URL, e.g. "ipfs.io". */
  IPFS_GATEWAY?: string;
}

interface PublishSnapshot {
  page: { uuid: string; name: string; slug: string; page_type: string | null };
  tags: unknown[];
  publishedAt: string;
}

const MANIFEST = {
  id: 'publish-ipfs',
  name: 'IPFS Publisher',
  version: '1.0.0',
  trustLevel: 'server-only',
  publishTarget: true,
};

const PINATA_API = 'https://api.pinata.cloud';

async function pinJson(env: PluginEnv, name: string, content: unknown): Promise<string> {
  const response = await fetch(`${PINATA_API}/pinning/pinJSONToIPFS`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${env.PINATA_JWT}`,
    },
    body: JSON.stringify({
      pinataMetadata: { name },
      pinataContent: content,
    }),
  });
  if (!response.ok) {
    throw new Error(`Pinata pin failed: ${response.status} ${await response.text()}`);
  }
  const result = (await response.json()) as { IpfsHash: string };
  return result.IpfsHash;
}

async function unpin(env: PluginEnv, cid: string): Promise<void> {
  const response = await fetch(`${PINATA_API}/pinning/unpin/${cid}`, {
    method: 'DELETE',
    headers: { authorization: `Bearer ${env.PINATA_JWT}` },
  });
  // Already gone is fine — the goal is "not pinned anymore".
  if (!response.ok && response.status !== 404) {
    throw new Error(`Pinata unpin failed: ${response.status} ${await response.text()}`);
  }
}

export default {
  async fetch(request: Request, env: PluginEnv): Promise<Response> {
    const path = new URL(request.url).pathname;

    if (path === '/__plugin/manifest') {
      return Response.json(MANIFEST);
    }

    if (!path.startsWith('/__plugin/publish/')) {
      return new Response('not found', { status: 404 });
    }

    if (request.method !== 'POST') return new Response('method not allowed', { status: 405 });

    // Publish endpoints are CMS-only: require this plugin's dedicated secret.
    const forbidden = requirePluginSecret(request, env.PLUGIN_SECRET);
    if (forbidden) return forbidden;
    if (!env.PINATA_JWT) {
      return new Response('PINATA_JWT is not configured', { status: 500 });
    }

    if (path === '/__plugin/publish/page') {
      const snapshot = (await request.json()) as PublishSnapshot;
      const uuid = snapshot.page.uuid;

      const cid = await pinJson(env, `cms-page-${uuid}`, snapshot);
      const previous = await env.PIN_INDEX.get(uuid);
      await env.PIN_INDEX.put(uuid, cid);

      // Drop the superseded pin; best effort — the new pin is already live.
      if (previous && previous !== cid) {
        await unpin(env, previous).catch((error) => console.error('unpin of previous CID failed:', error));
      }

      const gateway = env.IPFS_GATEWAY ?? 'ipfs.io';
      console.log(`[publish-ipfs] pinned ${snapshot.page.slug} → https://${gateway}/ipfs/${cid}`);
      return Response.json({ cid });
    }

    if (path === '/__plugin/publish/remove') {
      const { uuid } = (await request.json()) as { uuid: string };
      const cid = await env.PIN_INDEX.get(uuid);
      if (cid) {
        await unpin(env, cid);
        await env.PIN_INDEX.delete(uuid);
        console.log(`[publish-ipfs] unpinned ${uuid} (${cid})`);
      }
      return new Response('ok');
    }

    // /__plugin/publish/remove-tag is intentionally unimplemented: pinned
    // snapshots are immutable; tags refresh on the page's next publish.
    return new Response('not found', { status: 404 });
  },
};
