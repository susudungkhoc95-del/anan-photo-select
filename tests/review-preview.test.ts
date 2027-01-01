import { createHash } from "node:crypto";
import { Readable } from "node:stream";
import sharp from "sharp";
import { beforeEach, expect, it, vi } from "vitest";
import { reviewImageUrl } from "@/lib/photo-review-types";
import type { Photo } from "@/lib/types";
import { GET } from "@/app/api/review/image/route";

const db = vi.hoisted(() => ({
  admin: vi.fn(), record: vi.fn(), latest: vi.fn(), download: vi.fn(), cache: new Map<string, string>()
}));
vi.mock("@/lib/auth", () => ({ isAdmin: db.admin }));
vi.mock("@/lib/google", () => ({ openDriveReviewPhoto: db.download }));
vi.mock("@/lib/supabase", () => ({
  APP_RECORDS_TABLE: "app_records",
  readAppRecord: db.record,
  getSupabaseServer: () => ({ from: () => {
    const query: Record<string, unknown> = {};
    for (const method of ["select", "eq", "order", "limit"]) query[method] = () => query;
    query.maybeSingle = db.latest;
    return query;
  } })
}));
vi.mock("next/cache", () => ({
  unstable_cache: (generate: () => Promise<string>, [key]: string[]) => async () => {
    if (!db.cache.has(key)) db.cache.set(key, await generate());
    return db.cache.get(key);
  }
}));

const album = "00000000-0000-0000-0000-000000000001";
const photo: Photo = { id: "same", name: "01.jpg", folder: "same-folder" };
const request = (path: string) => new Request("https://test.invalid" + path);
const bytes = (color: string) => sharp({ create: { width: 900, height: 600, channels: 3, background: color } }).jpeg().toBuffer();
const file = (data: Buffer) => ({ data: Readable.from([data]), headers: new Headers({ "content-type": "image/jpeg" }) });
const hash = (b: Buffer) => createHash("sha256").update(b).digest("hex");
function select(number: number, current: Photo) {
  const round = { number, photos: [current] };
  db.record.mockImplementation((collection: string) => collection.endsWith("_albums") ? { id: album } : round);
  db.latest.mockResolvedValue({ data: { payload: round } });
}

beforeEach(() => {
  vi.resetAllMocks();
  db.cache.clear();
  db.admin.mockResolvedValue(true);
});

it("reuses each size for admin and client but switches bytes when a Drive ID is overwritten", async () => {
  const resize = vi.spyOn(sharp.prototype, "resize");
  try {
    for (const number of [1, 2]) {
      const original = await bytes(number === 1 ? "red" : "blue");
      const current = { ...photo, driveRevisionId: "rev" + number, driveSha256: hash(original) };
      select(number, current);
      db.download.mockImplementation(async () => file(original));
      for (const large of [false, true]) {
        const url = reviewImageUrl(album, number, current, false, large);
        expect(url).toContain("v=rev" + number);
        const [client, admin] = await Promise.all([GET(request(url)), GET(request(reviewImageUrl(album, number, current, true, large)))]);
        expect(client.status).toBe(200);
        expect(client.headers.get("cache-control")).toMatch(/^private, max-age=300/);
        expect(admin.headers.get("vary")).toBe("Cookie");
        const data = Buffer.from(await client.arrayBuffer());
        expect(Buffer.from(await admin.arrayBuffer())).toEqual(data);
        expect(Buffer.from(await (await GET(request(url))).arrayBuffer())).toEqual(data);
        expect((await sharp(data).metadata()).width).toBe(large ? 900 : 600);
        const rgb = await sharp(data).raw().toBuffer();
        expect(rgb[number === 1 ? 0 : 2]).toBeGreaterThan(245);
      }
      expect(db.download).toHaveBeenCalledTimes(number * 2);
      expect(resize).toHaveBeenCalledTimes(number * 2);
      expect(db.cache.size).toBe(number * 2);
    }
  } finally { resize.mockRestore(); }
});

it("authorizes before all cache hits and refuses forged or stale versions", async () => {
  const current = { ...photo, driveRevisionId: "protected" };
  select(2, current);
  db.download.mockResolvedValueOnce(file(await bytes("green")));
  const url = reviewImageUrl(album, 2, current);
  expect((await GET(request(url))).status).toBe(200);
  db.admin.mockResolvedValue(false);
  for (const path of [url + "&admin=1", url.replace("round=2", "round=1"), url.replace("protected", "wrong"), url.replace("same", "other")]) {
    const result = await GET(request(path));
    expect(result.status).toBeGreaterThanOrEqual(400);
    expect(result.headers.get("cache-control")).toContain("no-store");
  }
  db.record.mockResolvedValue(null);
  expect((await GET(request(url))).status).toBe(404);
  expect(db.download).toHaveBeenCalledOnce();
});

it("does not poison the cache on a content mismatch, Sharp fallback or missing revision", async () => {
  const valid = await bytes("red");
  const current = { ...photo, driveRevisionId: "verify", driveSha256: hash(valid) };
  select(1, current);
  db.download.mockResolvedValueOnce(file(await bytes("blue"))).mockResolvedValueOnce(file(valid));
  const url = reviewImageUrl(album, 1, current);
  expect((await GET(request(url))).status).toBe(404);
  expect(db.cache.size).toBe(0);
  expect((await GET(request(url))).status).toBe(200);
  for (const item of [{ ...photo, driveRevisionId: "fallback" }, photo]) {
    select(1, item);
    db.download.mockImplementation(async () => file(item.driveRevisionId ? Buffer.from("invalid") : valid));
    for (let i = 0; i < 2; i++) {
      const response = await GET(request(reviewImageUrl(album, 1, item)));
      expect(response.status).toBe(200);
      expect(response.headers.get("cache-control")).toBe("private, no-store");
      expect(response.headers.get("content-type")).toBe(item.driveRevisionId ? "image/jpeg" : "image/webp");
    }
  }
  expect(db.download).toHaveBeenCalledTimes(6);
  expect(db.cache.size).toBe(1);
});

it("reuses the shared processed preview on a fresh worker after checking album access", async () => {
  const current = { ...photo, driveRevisionId: "shared" };
  select(1, current);
  db.download.mockResolvedValueOnce(file(await bytes("gold")));
  const url = reviewImageUrl(album, 1, current);
  const first = await GET(request(url));
  expect(first.status).toBe(200);
  vi.resetModules();
  const { GET: coldGet } = await import("@/app/api/review/image/route");
  const second = await coldGet(request(url));
  expect(second.status).toBe(200);
  expect(Buffer.from(await second.arrayBuffer())).toEqual(Buffer.from(await first.arrayBuffer()));
  expect(db.download).toHaveBeenCalledOnce();
  expect(db.latest).toHaveBeenCalledTimes(2);
  expect(db.record).toHaveBeenCalledTimes(2);
});

it("shares only concurrent round reads and checks the latest round again after completion", async () => {
  const current = { ...photo, driveRevisionId: "burst" };
  select(1, current);
  db.download.mockResolvedValueOnce(file(await bytes("pink")));
  const url = reviewImageUrl(album, 1, current);
  const results = await Promise.all(Array.from({ length: 8 }, () => GET(request(url))));
  expect(results.map(result => result.status)).toEqual(Array(8).fill(200));
  expect(db.record).toHaveBeenCalledOnce();
  expect(db.latest).toHaveBeenCalledOnce();
  expect(db.download).toHaveBeenCalledOnce();
  select(2, current);
  expect((await GET(request(url))).status).toBe(404);
  expect(db.latest).toHaveBeenCalledTimes(2);
});

it("revalidates only the authorized size and revision without fetching bytes on a cold worker", async () => {
  const current = { ...photo, driveRevisionId: "etag" };
  select(1, current);
  const original = await bytes("orange");
  db.download.mockImplementation(async () => file(original));
  const url = reviewImageUrl(album, 1, current);
  const first = await GET(request(url));
  const tag = first.headers.get("etag");
  expect(tag).toBeTruthy();
  const conditional = (path: string) => new Request(request(path), { headers: { "If-None-Match": tag! } });
  db.cache.clear();
  vi.resetModules();
  const { GET: coldGet } = await import("@/app/api/review/image/route");
  const result = await coldGet(conditional(url));
  expect(result.status).toBe(304);
  expect(result.body).toBeNull();
  expect(db.download).toHaveBeenCalledOnce();
  expect((await coldGet(conditional(url + "&large=1"))).status).toBe(200);
  db.admin.mockResolvedValue(false);
  expect((await coldGet(conditional(url + "&admin=1"))).status).toBe(403);
  select(1, { ...current, driveRevisionId: "new" });
  expect((await coldGet(conditional(url))).status).toBe(404);
});
