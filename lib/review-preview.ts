import { createHash } from "node:crypto";
import { buffer } from "node:stream/consumers";
import { unstable_cache } from "next/cache";
import { openDriveReviewPhoto } from "@/lib/google";
import type { Photo } from "@/lib/types";

type Preview = { bytes: Buffer; type: string; processed: boolean };
const hot = new Map<string, Preview>();
const pending = new Map<string, Promise<Preview>>();
const memoryBudget = 32 * 1024 * 1024;
let used = 0;

function remember(key: string, preview: Preview) {
  if (!preview.processed || preview.bytes.length > memoryBudget) return;
  hot.set(key, preview);
  used += preview.bytes.length;
  for (const [id, entry] of hot) {
    if (used <= memoryBudget && hot.size <= 512) break;
    hot.delete(id);
    used -= entry.bytes.length;
  }
}

async function render(photo: Photo, width: number, signal: AbortSignal): Promise<Preview> {
  const file = await openDriveReviewPhoto(photo, signal, true);
  const original = await buffer(file.data);
  if (photo.driveSha256 && createHash("sha256").update(original).digest("hex") !== photo.driveSha256) {
    throw new Error("Drive photo content changed");
  }
  try {
    const { default: sharp } = await import("sharp");
    const bytes = await sharp(original).rotate()
      .resize({ width, height: width, fit: "inside", withoutEnlargement: true })
      .webp({ quality: 85, effort: 1 }).toBuffer();
    return { bytes, type: "image/webp", processed: true };
  } catch {
    const type = file.headers instanceof Headers ? file.headers.get("content-type") : file.headers["content-type"];
    if (typeof type !== "string" || !type.startsWith("image/")) throw new Error("Invalid Drive image");
    return { bytes: original, type, processed: false };
  }
}

// Limit simultaneous full-resolution decodes on a shared Fluid instance.
let active = 0;
const waiting: Array<() => void> = [];
async function limitedRender(photo: Photo, width: number, signal: AbortSignal) {
  if (active >= 3) await new Promise<void>(resolve => waiting.push(resolve));
  else active++;
  try {
    signal.throwIfAborted();
    return await render(photo, width, signal);
  } finally {
    const next = waiting.shift();
    if (next) next();
    else active--;
  }
}

async function sharedPreview(key: string, photo: Photo, width: number) {
  // A cancelled tab must not abort another viewer's identical request.
  const signal = AbortSignal.timeout(50_000);
  let rendered: Promise<Preview> | undefined;
  const generate = () => rendered ??= limitedRender(photo, width, signal);
  try {
    // The key pins the Drive revision, so age alone never requires another render.
    const encoded = await unstable_cache(async () => {
      const result = await generate();
      // Keep the serialized base64 value below the Next data cache entry limit.
      // A rejection skips persistence. Never store a fallback original.
      if (!result.processed || result.bytes.length > 1_400_000) throw new Error("Skip preview persistence");
      return result.bytes.toString("base64");
    }, [key], { revalidate: false })();
    return { bytes: Buffer.from(encoded, "base64"), type: "image/webp", processed: true };
  } catch {
    // Cache unavailable, oversized result or render error: reuse the same promise, even on failure.
    return generate();
  }
}

export function reviewPreviewKey(photo: Photo, width: 600 | 2400) {
  return JSON.stringify(["review-webp85-v1", photo.id, photo.driveRevisionId, photo.driveSha256, width]);
}

// Only call after resolving the authorized photo from the stored review round.
export async function reviewPreview(photo: Photo, width: 600 | 2400, signal: AbortSignal) {
  if (!photo.driveRevisionId) return limitedRender(photo, width, signal);
  const key = reviewPreviewKey(photo, width);
  const cached = hot.get(key);
  if (cached) {
    hot.delete(key);
    hot.set(key, cached);
    return cached;
  }
  const existing = pending.get(key);
  if (existing) return existing;
  const task = sharedPreview(key, photo, width);
  pending.set(key, task);
  try {
    const result = await task;
    remember(key, result);
    return result;
  } finally {
    pending.delete(key);
  }
}
