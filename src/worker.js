// Worker entry point. Files in public/ are served as static assets; /api/* comes here.
import { onRequestGet } from "../functions/api/[[path]].js";

export default {
  fetch(request, env) {
    if (!new URL(request.url).pathname.startsWith("/api/")) return env.ASSETS.fetch(request);
    if (request.method === "OPTIONS") {
      return new Response(null, { headers: { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "Content-Type, Accept-Encoding, Range" } });
    }
    if (request.method !== "GET" && request.method !== "HEAD") return new Response(null, { status: 405 });
    return onRequestGet({ request, env });
  },
};
