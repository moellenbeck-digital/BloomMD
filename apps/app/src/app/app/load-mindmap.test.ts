import { expect, test } from "bun:test";
import { loadMindmap } from "./load-mindmap";
test('@t1222 missing note has a typed error instead of raw server text', async () => {
  const original = globalThis.fetch;
  globalThis.fetch = (async () => new Response('{"error":"Mindmap not found."}', { status: 404 })) as unknown as typeof fetch;
  try { await expect(loadMindmap('gone.md')).rejects.toMatchObject({ name: 'DOCUMENT_NOT_FOUND' }); }
  finally { globalThis.fetch = original; }
});
test('@t1222 other failures are not classified as missing', async () => {
  const original = globalThis.fetch;
  globalThis.fetch = (async () => new Response('unavailable', { status: 503 })) as unknown as typeof fetch;
  try { await expect(loadMindmap('gone.md')).rejects.toMatchObject({ name: 'Error', message: 'unavailable' }); }
  finally { globalThis.fetch = original; }
});
