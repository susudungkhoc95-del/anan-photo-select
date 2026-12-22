import { Readable } from "node:stream";
import { buffer } from "node:stream/consumers";
import { isAdmin } from "@/lib/auth";
import { openDriveReviewPhoto } from "@/lib/google";
import { assertReviewPhoto } from "@/lib/photo-review";

export const runtime = "nodejs";
export const maxDuration = 60;

export async function GET(request: Request) {
  const query = new URL(request.url).searchParams;
  const photoId = query.get("photoId") || "";
  try {
    const photo = await assertReviewPhoto(query.get("albumId") || "", Number(query.get("round")), photoId,
      query.get("admin") === "1" && await isAdmin());
    const file = await openDriveReviewPhoto(photo, request.signal);
    const originalType = file.headers instanceof Headers
      ? file.headers.get("content-type") : file.headers["content-type"];
    const headers = {
      "Cache-Control": "private, no-store",
      "Content-Security-Policy": "sandbox; default-src 'none'",
      "X-Content-Type-Options": "nosniff"
    };
    const resize = await import("sharp").then(({ default: sharp }) => sharp).catch(() => null);
    if (!resize) {
      if (typeof originalType !== "string" || !originalType.startsWith("image/")) {
        file.data.destroy();
        return new Response(null, { status: 404 });
      }
      return new Response(Readable.toWeb(file.data) as ReadableStream<Uint8Array>, {
        headers: { ...headers, "Content-Type": originalType }
      });
    }
    const original = await buffer(file.data);
    const width = query.get("large") === "1" ? 2400 : 600;
    const preview = await resize(original).rotate()
      .resize({ width, height: width, fit: "inside", withoutEnlargement: true })
      .webp({ quality: 85 }).toBuffer().catch(() => null);
    const contentType = preview ? "image/webp" : originalType;
    if (typeof contentType !== "string" || !contentType.startsWith("image/")) {
      return new Response(null, { status: 404 });
    }
    return new Response(new Uint8Array(preview ?? original), {
      headers: { ...headers, "Content-Type": contentType }
    });
  } catch {
    return new Response(null, { status: 404 });
  }
}
