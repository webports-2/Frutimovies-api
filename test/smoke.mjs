// Offline smoke test: starts `wrangler pages dev` and checks routing and the proxy lock.
import { spawn } from "node:child_process";
import { createHmac } from "node:crypto";
import assert from "node:assert";

const PORT = 8799, BASE = `http://127.0.0.1:${PORT}`;
const server = spawn("npx", ["wrangler", "pages", "dev", "--port", String(PORT), "--binding", "PROXY_SECRET=s", "--binding", "TMDB_API_KEY=x"], { stdio: "ignore", detached: true });
import { writeFileSync, rmSync } from "node:fs";
writeFileSync("public/list.m3u8", "#EXTM3U\n#EXTINF:4,\nseg1.ts\n");
try {
  for (let i = 0; i < 60; i++) {
    try { await fetch(BASE + "/api/sources"); break; } catch { await new Promise((r) => setTimeout(r, 500)); }
  }
  const sources = await (await fetch(BASE + "/api/sources")).json();
  assert(sources.custom.some((p) => p.id === "hexa") && sources.sources.length);
  assert.equal((await fetch(BASE + "/api/proxy?url=https://example.com/")).status, 403);
  assert.equal((await fetch(BASE + "/api/stream/movie/abc")).status, 404);
  assert.equal((await fetch(BASE + "/api/stream/movie/550?provider=nope")).status, 404);

  // a validly signed request must get past the lock and rewrite a playlist
  const url = `${BASE}/list.m3u8`, host = new URL(url).host, exp = "9999999999";
  const sig = createHmac("sha256", "s").update(JSON.stringify([host, "", exp])).digest("hex");
  const r = await fetch(`${BASE}/api/proxy?${new URLSearchParams({ url, headers: "", exp, sig })}`);
  const text = await r.text();
  assert.equal(r.status, 200, text);
  assert(text.includes("/api/proxy?url=") && text.includes("sig="), text);
  console.log("ok:", sources.custom.length, "custom +", sources.sources.length, "p-stream providers");
} finally {
  rmSync("public/list.m3u8");
  try { process.kill(-server.pid); } catch {}
}
