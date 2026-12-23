// Pages build step. Workers can't compile downloaded code at request time, so the player
// JS/wasm is downloaded here and bundled as ordinary modules. Nothing downloaded is executed here.
// A failed download writes a stub, so the deploy still succeeds and that provider returns [].
import { writeFile, mkdir } from "node:fs/promises";
import { build } from "esbuild";
import { resolve } from "node:path";

const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const OUT = new URL("../src/generated/", import.meta.url);
const HEXA = process.env.HEXA_API || "https://themoviedb.vidsrc.su";
const VIDLINK = process.env.VIDLINK_BASE || "https://vidlink.pro";
const VIDZEE = process.env.VIDZEE_BASE || "https://player.vidzee.wtf";
const GOROOT = process.env.GO_CDN || "https://cdn.jsdelivr.net/gh/golang/go@";

async function get(url, referer, type = "text") {
  const r = await fetch(url, { headers: { "User-Agent": UA, Referer: referer }, signal: AbortSignal.timeout(20000) });
  if (!r.ok) throw new Error(`${url} -> ${r.status}`);
  return type === "text" ? r.text() : Buffer.from(await r.arrayBuffer());
}
const put = (name, data) => writeFile(new URL(name, OUT), data);

// parses without running; module code is strict, so reject what wouldn't bundle
const parses = (src) => {
  try { new Function('"use strict";' + src); return true; } catch { return false; }
};

async function hexa() {
  const ref = "https://vidsrc.su/";
  const [glue, wasm] = await Promise.all([
    get(`${HEXA}/assets/wasm/img_data.js`, ref),
    get(`${HEXA}/assets/wasm/img_data_bg.wasm`, ref, "bin"),
  ]);
  const code = glue
    .replace(/^export (async )?function /gm, "$1function ")
    .replace(/^export (\{[^}]*\}|default [^;\n]*);?$/gm, "")
    .replace(/import\.meta\.url/g, JSON.stringify(`${HEXA}/assets/wasm/`));
  if (!parses(code)) throw new Error("glue does not parse");
  await put("hexa.wasm", wasm);
  await put("hexa.js", `import wasm from "./hexa.wasm";
export default function load(env) {
const { window, self, globalThis, document, navigator, screen, localStorage, performance, Window, HTMLCanvasElement, CanvasRenderingContext2D } = env;
${code}
initSync({ module: wasm });
return { get_img_key, process_img_data };
}
`);
}

async function vidlink() {
  const ref = VIDLINK + "/";
  const html = await get(`${VIDLINK}/movie/550`, ref);
  const paths = [...new Set(html.match(/\/_next\/static\/chunks\/[\w%./-]+?\.js/g) || [])]
    .filter((p) => !/\/(webpack|polyfills|main-app)-/.test(p));
  const chunks = (await Promise.all(paths.map((p) => get(VIDLINK + p, ref))))
    .filter((s) => s.includes("webpackChunk_N_E") && parses(s));
  const wasm = await get(`${VIDLINK}/fu.wasm`, ref, "bin");
  const ver = wasm.toString("latin1").match(/go1\.\d+(?:\.\d+)?/)?.[0];
  if (!ver) throw new Error("go version not found");
  const dir = Number(ver.split(".")[1]) >= 24 ? "lib" : "misc";
  const exec = await get(`${GOROOT}${ver}/${dir}/wasm/wasm_exec.js`, ref);
  if (!chunks.length || !parses(exec)) throw new Error("no usable chunks");
  const wrap = (src) => `(env) => { const { window, self, globalThis, setTimeout, clearTimeout, setInterval, clearInterval } = env;\n${src}\n}`;
  await put("vidlink.wasm", wasm);
  await put("vidlink.js", `import wasm from "./vidlink.wasm";
export default { wasm, chunks: [${chunks.map(wrap).join(",\n")}], wasmExec: ${wrap(exec)} };
`);
}

async function vidzee() {
  const js = await get(`${VIDZEE}/assets/streams-BHpSC3gU.js`, VIDZEE + "/");
  const b64 = js.match(/["'](AGFzbQ[A-Za-z0-9+/=]+)["']/)?.[1];
  if (!b64) throw new Error("wasm not found");
  await put("vidzee.wasm", Buffer.from(b64, "base64"));
  await put("vidzee.js", `import wasm from "./vidzee.wasm";\nexport default wasm;\n`);
}

await mkdir(OUT, { recursive: true });

const SRC = resolve("node_modules/@p-stream/providers/src");
const atPaths = {
  name: "at-paths",
  setup: (b) => {
    b.onResolve({ filter: /^@\// }, ({ path, kind }) => b.resolve("./" + path.slice(2), { resolveDir: SRC, kind }));
    // leave npm packages for wrangler to bundle, so their require() of Node built-ins works
    b.onResolve({ filter: /^(@[^/]+\/|[^./@])/ }, ({ path }) => ({ path, external: true }));
  },
};

// p-stream ships TypeScript with "@/" path aliases that wrangler won't resolve inside node_modules
await build({
  entryPoints: ["node_modules/@p-stream/providers/src/index.ts"],
  outfile: "src/generated/pstream.js",
  bundle: true, format: "esm", platform: "node", logLevel: "warning",
  plugins: [atPaths],
});
for (const [name, fn] of Object.entries({ hexa, vidlink, vidzee })) {
  try {
    if (process.argv.includes("--stub")) throw new Error("stub requested");
    await fn();
    console.log(`[players] ${name}: bundled`);
  } catch (e) {
    await put(`${name}.js`, "export default null;\n");
    console.log(`[players] ${name}: stubbed (${e.message})`);
  }
}
