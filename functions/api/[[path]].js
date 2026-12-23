import { tmdb } from "../../src/tmdb.js";
import { PROVIDERS, childUrl, scrapeAll, upstreamHeaders } from "../../src/providers.js";
import { listPstream, pstreamTasks } from "../../src/pstream.js";

const TTL = 6 * 60 * 60; // seconds a playback signature stays valid
const BLOCKED = new Set(["host", "content-length", "connection", "range"]);
const PASS = ["content-type", "content-length", "content-range", "accept-ranges"];
const cache = new Map();

const json = (data, status = 200) =>
  Response.json(data, { status, headers: { "Access-Control-Allow-Origin": "*" } });

// The proxy only serves URLs this API handed out. The signature covers host + headers +
// expiry, so a playlist with thousands of segments costs one HMAC per host, not per line.
function makeSigner(secret) {
  const enc = new TextEncoder();
  const key = crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const memo = new Map();
  const sign = (host, headers, exp) => {
    const msg = JSON.stringify([host, headers, exp]);
    if (!memo.has(msg)) {
      memo.set(msg, key.then((k) => crypto.subtle.sign("HMAC", k, enc.encode(msg))).then((b) =>
        [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("")));
    }
    return memo.get(msg);
  };
  const link = async (url, headers, exp) =>
    `/api/proxy?${new URLSearchParams({ url, headers, exp, sig: await sign(new URL(url).host, headers, exp) })}`;
  return { sign, link };
}

function parseHeaders(raw) {
  try {
    return Object.fromEntries(Object.entries(JSON.parse(raw || "{}")).filter(
      ([k, v]) => (typeof v === "string" || v === null) && !BLOCKED.has(k.toLowerCase())));
  } catch {
    return {};
  }
}

async function proxy(request, q, signer) {
  const url = q.get("url");
  const headers = q.get("headers") || "";
  const exp = q.get("exp") || "";
  if (!url || !URL.canParse(url) || !/^https?:/.test(url)) return json({ error: "url required" }, 400);
  if (Number(exp) < Date.now() / 1000 || q.get("sig") !== (await signer.sign(new URL(url).host, headers, exp))) {
    return json({ error: "bad or expired signature" }, 403);
  }
  const send = upstreamHeaders(url, parseHeaders(headers));
  const range = request.headers.get("range");
  if (range) send.Range = range;

  const r = await fetch(url, { headers: send, signal: request.signal });
  if (!r.ok) return new Response(null, { status: r.status });

  const out = new Headers({ "Access-Control-Allow-Origin": "*" });
  const type = r.headers.get("content-type") || "";
  const [peek, body] = r.body ? r.body.tee() : [null, null];
  let head = "";
  if (peek) {
    const reader = peek.getReader();
    const first = await reader.read();
    head = first.value ? new TextDecoder().decode(first.value.subarray(0, 16)) : "";
    reader.cancel().catch(() => {});
  }

  if (type.includes("mpegurl") || head.trimStart().startsWith("#EXTM3U")) {
    const text = await new Response(body).text();
    const token = new URL(url).searchParams.get("token");
    const wrap = (ref) => signer.link(childUrl(ref, r.url || url, token), headers, exp);
    const lines = await Promise.all(text.split("\n").map(async (raw) => {
      const line = raw.trim();
      if (!line) return raw;
      if (!line.startsWith("#")) return wrap(line);
      const uri = line.match(/URI="([^"]+)"/)?.[1];
      if (!uri) return raw;
      const wrapped = await wrap(uri);
      return line.replace(/URI="[^"]+"/, () => `URI="${wrapped}"`);
    }));
    out.set("Content-Type", "application/vnd.apple.mpegurl");
    return new Response(lines.join("\n"), { headers: out });
  }

  for (const h of PASS) if (r.headers.has(h)) out.set(h, r.headers.get(h));
  if (!type) out.set("Content-Type", "application/octet-stream");
  return new Response(body, { status: r.status, headers: out });
}

async function streams(signer, only, type, id, season, episode) {
  const all = [...PROVIDERS, ...pstreamTasks(type)];
  const tasks = only ? all.filter((t) => t.id === only) : all;
  if (!tasks.length) return json({ error: "unknown provider" }, 404);

  const key = [only, type, id, season, episode].join(":");
  let hit = cache.get(key);
  if (!hit || Date.now() - hit.at > 10 * 60 * 1000) {
    hit = { at: Date.now(), list: await scrapeAll(type, id, season, episode, tasks) };
    if (hit.list.length) cache.set(key, hit);
    if (cache.size > 100) cache.delete(cache.keys().next().value);
  }
  const exp = String(Math.floor(Date.now() / 1000) + TTL);
  return json({
    streams: await Promise.all(hit.list.map(async (s) => ({
      ...s,
      play: await signer.link(s.url, s.headers ? JSON.stringify(s.headers) : "", exp),
    }))),
  });
}

export async function onRequestGet({ request, env }) {
  globalThis.CONFIG = env;
  const { pathname, searchParams: q } = new URL(request.url);
  const [a, b, c, d, e] = pathname.split("/").slice(2);
  const secret = env.PROXY_SECRET || env.TMDB_API_KEY;
  const num = (...v) => v.every((x) => /^\d+$/.test(x || ""));
  const page = q.get("page");

  try {
    if (a === "sources") {
      return json({ custom: PROVIDERS.map(({ id, name }) => ({ id, name })), ...listPstream() });
    }
    if (!secret) return json({ error: "set TMDB_API_KEY in the Pages settings" }, 500);
    const signer = makeSigner(secret);
    if (a === "proxy") return await proxy(request, q, signer);
    if (a === "stream" && b === "movie" && num(c)) return await streams(signer, q.get("provider"), "movie", c);
    if (a === "stream" && b === "tv" && num(c, d, e)) return await streams(signer, q.get("provider"), "tv", c, d, e);
    if (a === "search" && ["movie", "tv", "multi"].includes(b)) {
      if (!q.get("query")) return json({ error: "query required" }, 400);
      return json(await tmdb(`/search/${b}`, { query: q.get("query"), page }));
    }
    if (a === "trending" && ["all", "movie", "tv"].includes(b) && ["day", "week"].includes(c)) {
      return json(await tmdb(`/trending/${b}/${c}`, { page }));
    }
    if ((a === "movie" || a === "tv") && num(b)) {
      if (!c) return json(await tmdb(`/${a}/${b}`, { append_to_response: "external_ids" }));
      if (a === "tv" && c === "season" && num(d)) return json(await tmdb(`/tv/${b}/season/${d}`));
    }
    return json({ error: "not found" }, 404);
  } catch (err) {
    console.log("[api]", err.message);
    return json({ error: "request failed" }, err.status === 404 ? 404 : 500);
  }
}
