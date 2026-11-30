import { Readable } from "node:stream";
import { NextResponse } from "next/server";
import { getPhotoDownload } from "@/lib/google";

export const runtime = "nodejs";
export const maxDuration = 60;

function attachment(filename: string) {
  const name = filename.replace(/[\x00-\x1f\x7f/\\]/g, "_").trim().toWellFormed() || "photo";
  const fallback = name.replace(/[^\x20-\x7e]|\"/g, "_");
  const encoded = encodeURIComponent(name).replace(/[!'()*]/g, (char) => `%${char.charCodeAt(0).toString(16)}`);
  return `attachment; filename="${fallback}"; filename*=UTF-8''${encoded}`;
}

export async function GET(request: Request) {
  const query = new URL(request.url).searchParams;
  try {
    const { body, name } = await getPhotoDownload(query.get("albumId") || "", query.get("photoId") || "");
    return new Response(Readable.toWeb(body) as ReadableStream<Uint8Array>, {
      headers: {
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
        "Content-Type": "application/octet-stream",
        "Content-Disposition": attachment(name)
      }
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Không tải được ảnh.";
    return NextResponse.json({ error: message }, { status: 404 });
  }
}
