import { HTML_LIMITED_BOT_UA_RE } from "next/dist/shared/lib/router/utils/html-bots.js";

/** @type {import('next').NextConfig} */
const nextConfig = {
  // Keep link previews in the initial HTML for Zalo as well as Next.js's default bots.
  htmlLimitedBots: new RegExp(`${HTML_LIMITED_BOT_UA_RE.source}|Zalo`, HTML_LIMITED_BOT_UA_RE.flags),
  outputFileTracingIncludes: {
    "/api/review/image": ["./node_modules/sharp/**/*", "./node_modules/@img/sharp-*/**/*"]
  }
};

export default nextConfig;
