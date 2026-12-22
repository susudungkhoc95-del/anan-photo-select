import { buffer } from "node:stream/consumers";
import sharp from "sharp";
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
    const original = await buffer(file.data);
    const width = query.get("large") === "1" ? 2400 : 600;
    const preview = await sharp(original).rotate()
      .resize({ width, height: width, fit: "inside", withoutEnlargement: true })
      .webp({ quality: 85 }).toBuffer().catch(() => null);
    const originalType = file.headers instanceof Headers
      ? file.headers.get("content-type") : file.headers["content-type"];
    const contentType = preview ? "image/webp" : originalType;
    if (typeof contentType !== "string" || !contentType.startsWith("image/")) {
      return new Response(null, { status: 404 });
    }
    return new Response(new Uint8Array(preview ?? original), {
      headers: {
        "Content-Type": contentType,
        "Cache-Control": "private, no-store",
        "Content-Security-Policy": "sandbox; default-src 'none'",
        "X-Content-Type-Options": "nosniff"
      }
    });
  } catch {
    return new Response(null, { status: 404 });
  }
}
