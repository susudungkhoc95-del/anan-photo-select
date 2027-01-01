const encoder = new TextEncoder();
const deny = status => new Response(null, { status, headers: { "Cache-Control": "no-store" } });

async function authorized(url, secret) {
  const signature = url.searchParams.get("sig");
  const exp = Number(url.searchParams.get("exp"));
  const now = Math.floor(Date.now() / 1000);
  if (!secret || secret.length < 32 || !/^[a-f0-9]{64}$/.test(signature || "") ||
      !Number.isSafeInteger(exp) || exp <= now || exp > now + 330) return false;
  const key = await crypto.subtle.importKey("raw", encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" }, false, ["verify"]);
  return crypto.subtle.verify("HMAC", key, Uint8Array.from(signature.match(/../g), x => parseInt(x, 16)),
    encoder.encode(url.pathname + ":" + exp));
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (!/^\/v1\/[0-9a-f]{64}\/(600|2400)$/.test(url.pathname)) return deny(404);
    const name = url.pathname.slice(1);
    if (request.method === "PUT") {
      const token = env.REVIEW_EDGE_UPLOAD_TOKEN;
      if (!token || token.length < 32 || request.headers.get("Authorization") !== "Bearer " + token) return deny(403);
      const type = request.headers.get("Content-Type");
      if (!["image/webp", "image/jpeg"].includes(type)) return deny(415);
      const size = Number(request.headers.get("Content-Length"));
      if (!size || size > 12 * 1024 * 1024) return deny(413);
      await env.PREVIEWS.put(name, request.body, {
        httpMetadata: { contentType: type }, onlyIf: { etagDoesNotMatch: "*" }
      });
      return deny(204);
    }
    if (request.method !== "GET" || !await authorized(url, env.REVIEW_EDGE_SECRET)) return deny(403);
    // Check the signed link before looking up a shared edge entry.
    const cacheKey = new Request(url.origin + url.pathname);
    let response = await caches.default.match(cacheKey);
    if (!response) {
      const object = await env.PREVIEWS.get(name);
      if (!object) return deny(404);
      response = new Response(object.body, { headers: {
        "Content-Type": object.httpMetadata.contentType,
        "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy": "sandbox; default-src 'none'",
        "Cache-Control": "public, max-age=86400"
      } });
      ctx.waitUntil(caches.default.put(cacheKey, response.clone()));
    }
    const headers = new Headers(response.headers);
    headers.set("Cache-Control", "private, max-age=" + Math.max(0,
      Number(url.searchParams.get("exp")) - Math.floor(Date.now() / 1000)) + ", must-revalidate");
    return new Response(response.body, { headers });
  }
};
