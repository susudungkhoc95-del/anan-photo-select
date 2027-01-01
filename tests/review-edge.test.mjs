import { afterEach, expect, it, vi } from "vitest";
import { withPreviewLinks, previewWriter } from "@/lib/review-edge";
import worker from "../cloudflare/review/worker.mjs";

const photo = { id: "drive", driveRevisionId: "rev", driveSha256: "a".repeat(64) };
const env = { REVIEW_EDGE_SECRET: "s".repeat(48), REVIEW_EDGE_UPLOAD_TOKEN: "t".repeat(48),
  REVIEW_EDGE_ORIGIN: "https://review.invalid" };
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.useRealTimers(); });

it("keeps the original route when the worker or revision is unavailable", () => {
  vi.stubEnv("REVIEW_EDGE_ORIGIN", "");
  expect(withPreviewLinks(photo, false)).toEqual(photo);
  expect(previewWriter(photo, 600)).toBeUndefined();
  for (const [k,v] of Object.entries(env)) vi.stubEnv(k,v);
  expect(withPreviewLinks({ ...photo, driveRevisionId: undefined }, false)).toEqual({ ...photo, driveRevisionId: undefined });
  expect(withPreviewLinks(photo, true).preview.large).toBeUndefined();
});

it("verifies signed requests before R2 and edge cache hits, including expiry and size", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  for (const [k,v] of Object.entries(env)) vi.stubEnv(k,v);
  const cache = new Map(), objects = new Map();
  vi.stubGlobal("caches", { default: {
    match: key => cache.get(key.url)?.clone(), put: (key, value) => cache.set(key.url, value)
  } });
  const get = vi.fn(name => objects.get(name));
  const put = vi.fn((name, body, opts) => objects.set(name, { body, httpMetadata: opts.httpMetadata }));
  const run = (url, init) => worker.fetch(new Request(url, init), { ...env, PREVIEWS: { get, put } }, { waitUntil() {} });
  const { small, large } = withPreviewLinks(photo, false).preview;
  expect((await run(small)).status).toBe(404);
  expect((await run(small, { method: "PUT" })).status).toBe(403);
  vi.stubGlobal("fetch", (url, init) => run(url, { ...init, headers: { ...init.headers, "Content-Length": String(init.body.length) } }));
  await previewWriter(photo, 600)(Buffer.from("sample"));
  expect(put).toHaveBeenCalledOnce();
  const response = await run(small);
  expect(response.headers.get("cache-control")).toMatch(/^private/);
  expect(await response.text()).toBe("sample");
  expect(await (await run(small)).text()).toBe("sample");
  expect(get).toHaveBeenCalledTimes(2);
  expect((await run(large.replace("/2400?", "/600?"))).status).toBe(403);
  vi.setSystemTime(Date.now() + 301000);
  expect((await run(small)).status).toBe(403);
});
