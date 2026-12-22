import { env } from 'cloudflare:workers';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import plugin from '../src/index';

// These cases used to live in the CMS repo's test/publish.test.ts, where they
// reached across into this repository's source. They belong here, next to the
// code they cover: the plugin's fetch handler is driven directly, and Pinata —
// the only outbound dependency — is stubbed, so nothing touches the network.

const PAGE_UUID = '7f1d6e2a-0000-4000-8000-0123456789ab';

const SNAPSHOT = {
  page: { uuid: PAGE_UUID, name: 'Launch day', slug: 'launch-day', page_type: 'article' },
  tags: [],
  publishedAt: '2026-11-01T09:00:00.000Z',
};

/** One chronological log of Pinata calls, so ordering is assertable. */
type PinataCall =
  | { kind: 'pin'; name: string; cid: string; auth: string | null }
  | { kind: 'unpin'; cid: string; auth: string | null };

const realFetch = globalThis.fetch;
let calls: PinataCall[];

beforeEach(async () => {
  // KV is shared by every test in this file, so forget the last test's pin.
  await env.PIN_INDEX.delete(PAGE_UUID);
  calls = [];
  let nextCid = 0;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const auth = new Headers(init?.headers).get('authorization');

    if (url === 'https://api.pinata.cloud/pinning/pinJSONToIPFS') {
      const body = JSON.parse(String(init?.body)) as { pinataMetadata: { name: string } };
      const cid = `bafytest${++nextCid}`;
      calls.push({ kind: 'pin', name: body.pinataMetadata.name, cid, auth });
      return Response.json({ IpfsHash: cid });
    }

    const unpin = url.match(/^https:\/\/api\.pinata\.cloud\/pinning\/unpin\/(.+)$/);
    if (unpin) {
      calls.push({ kind: 'unpin', cid: unpin[1], auth });
      return new Response('ok');
    }

    throw new Error(`unexpected outbound request: ${url}`);
  }) as typeof fetch;
});

afterEach(() => {
  globalThis.fetch = realFetch;
});

function post(path: string, body: unknown, secret: string | null = env.PLUGIN_SECRET): Promise<Response> {
  const headers = new Headers({ 'content-type': 'application/json' });
  if (secret !== null) headers.set('x-plugin-secret', secret);
  return plugin.fetch(
    new Request(`https://publish-ipfs.test${path}`, { method: 'POST', headers, body: JSON.stringify(body) }),
    env,
  );
}

describe('publish-ipfs plugin', () => {
  it('pins the snapshot on publish and records the CID', async () => {
    const response = await post('/__plugin/publish/page', SNAPSHOT);

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ cid: 'bafytest1' });
    expect(calls).toEqual([
      { kind: 'pin', name: `cms-page-${PAGE_UUID}`, cid: 'bafytest1', auth: `Bearer ${env.PINATA_JWT}` },
    ]);
    await expect(env.PIN_INDEX.get(PAGE_UUID)).resolves.toBe('bafytest1');
  });

  it('unpins the previous CID only after the new one is pinned', async () => {
    await post('/__plugin/publish/page', SNAPSHOT);
    const response = await post('/__plugin/publish/page', SNAPSHOT);

    await expect(response.json()).resolves.toEqual({ cid: 'bafytest2' });
    await expect(env.PIN_INDEX.get(PAGE_UUID)).resolves.toBe('bafytest2');
    // Ordering matters: unpinning first would leave a window with no pin at all.
    expect(calls.map((call) => [call.kind, call.cid])).toEqual([
      ['pin', 'bafytest1'],
      ['pin', 'bafytest2'],
      ['unpin', 'bafytest1'],
    ]);
  });

  it('unpins and forgets the CID on remove', async () => {
    await post('/__plugin/publish/page', SNAPSHOT);
    const response = await post('/__plugin/publish/remove', { uuid: PAGE_UUID });

    expect(response.status).toBe(200);
    expect(calls).toEqual([
      { kind: 'pin', name: `cms-page-${PAGE_UUID}`, cid: 'bafytest1', auth: `Bearer ${env.PINATA_JWT}` },
      { kind: 'unpin', cid: 'bafytest1', auth: `Bearer ${env.PINATA_JWT}` },
    ]);
    await expect(env.PIN_INDEX.get(PAGE_UUID)).resolves.toBeNull();
  });

  it('rejects a publish call without the shared secret', async () => {
    const missing = await post('/__plugin/publish/page', SNAPSHOT, null);
    const wrong = await post('/__plugin/publish/page', SNAPSHOT, 'not-the-secret');

    expect(missing.status).toBe(403);
    expect(wrong.status).toBe(403);
    // Rejected before any pinning happens.
    expect(calls).toEqual([]);
    await expect(env.PIN_INDEX.get(PAGE_UUID)).resolves.toBeNull();
  });
});
