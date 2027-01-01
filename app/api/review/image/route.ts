import { after } from "next/server";
import { previewWriter, withPreviewLinks } from "@/lib/review-edge";
import { createHash } from "node:crypto";
import { isAdmin } from "@/lib/auth";
import { assertReviewPhoto, getReviewAlbum } from "@/lib/photo-review";
import { reviewPreview, reviewPreviewKey } from "@/lib/review-preview";

export const runtime = "nodejs";
export const maxDuration = 60;

const noStore = { "Cache-Control": "private, no-store" };

const pendingAlbums = new Map<string, ReturnType<typeof getReviewAlbum>>();

async function readImageAlbum(id: string) {
  const pending = pendingAlbums.get(id);
  if (pending) return pending;
  const request = getReviewAlbum(id);
  pendingAlbums.set(id, request);
  try {
    return await request;
  } finally {
    pendingAlbums.delete(id);
  }
}

export async function GET(request: Request) {
  const query = new URL(request.url).searchParams;
  try {
    const admin = query.get("admin") === "1";
    if (admin && !await isAdmin()) return new Response(null, { status: 403, headers: noStore });
    const album = await readImageAlbum(query.get("albumId") || "");
    const photo = await assertReviewPhoto(album.id, Number(query.get("round")),
      query.get("photoId") || "", admin);
    const version = query.get("v");
    if (version !== null && version !== photo.driveRevisionId) {
      return new Response(null, { status: 404, headers: noStore });
    }
    const width = query.get("large") === "1" ? 2400 : 600;
    if (query.get("renew") === "1") {
      const links = withPreviewLinks(photo, admin).preview;
      const location = width === 600 ? links?.small : links?.large;
      if (location) return new Response(null, { status: 302, headers: { ...noStore, Location: location } });
    }
    // Validate access and revision before allowing reuse, even on a cold worker.
    const cacheHeaders: Record<string, string> = { ...noStore, Vary: "Cookie" };
    if (version) {
      const digest = createHash("sha256").update(reviewPreviewKey(photo, width)).digest("base64url");
      cacheHeaders.ETag = `W/"${digest}"`;
      cacheHeaders["Cache-Control"] = "private, max-age=300, must-revalidate";
      if (request.headers.get("if-none-match") === cacheHeaders.ETag) {
        return new Response(null, { status: 304, headers: cacheHeaders });
      }
    }
    const preview = await reviewPreview(photo, width, request.signal);
    const write = preview.processed && previewWriter(photo, width);
    if (write && query.get("fill") === "1") after(() => write(preview.bytes));
    return new Response(new Uint8Array(preview.bytes), {
      headers: {
        "Content-Type": preview.type,
        ...(preview.processed ? cacheHeaders : noStore),
        "Content-Security-Policy": "sandbox; default-src 'none'",
        "X-Content-Type-Options": "nosniff"
      }
    });
  } catch {
    return new Response(null, { status: 404, headers: noStore });
  }
}
