// Decode timing for the Open3SDCM WebAssembly module (Node), optionally against
// a second build of the module: same input, time of each, and whether the two
// decode to exactly the same mesh.
//
// Run from the repo root:
//   node Wasm/test/bench.mjs [--baseline <other/open3sdcm.js>] [--runs N] [file.dcm ...]
//
// Without files it decodes every scan listed in Wasm/test/fixtures.json. Each
// file is parsed N times (default 3) in a fresh module instance and the best
// time is reported. With --baseline (e.g. a build of an older commit, or the
// GitHub Pages demo's open3sdcm.js + open3sdcm.wasm saved side by side), every
// file is decoded by both builds and the vertices, triangles, UVs, texture
// bytes and base colour must be identical; the script fails if any differ.
// Timings are printed, never checked. The module under test defaults to
// builds/wasm-release/bin/open3sdcm.js; set OPEN3SDCM_WASM_JS to override.

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "..", "..");
const moduleJs = path.resolve(
    process.env.OPEN3SDCM_WASM_JS || path.join(repoRoot, "builds/wasm-release/bin/open3sdcm.js"));

const args = process.argv.slice(2);
let baselineJs = null;
let runs = 3;
const files = [];
for (let i = 0; i < args.length; i++) {
  if (args[i] === "--baseline") baselineJs = path.resolve(args[++i] ?? "");
  else if (args[i] === "--runs") runs = Number(args[++i]);
  else files.push(args[i]);
}
if (!Number.isInteger(runs) || runs < 1) {
  console.error("FAIL: usage: node bench.mjs [--baseline <open3sdcm.js>] [--runs N] [file.dcm ...]");
  process.exit(1);
}
if (files.length === 0) {
  const fixtures = JSON.parse(fs.readFileSync(path.join(here, "fixtures.json"), "utf8"));
  files.push(...Object.keys(fixtures).map((f) => path.join(repoRoot, f)));
}
for (const js of [moduleJs, baselineJs].filter(Boolean)) {
  if (!fs.existsSync(js)) {
    console.error(`FAIL: WebAssembly module not found: ${js} (set OPEN3SDCM_WASM_JS or build it first)`);
    process.exit(1);
  }
}

const load = async (js) => (await import(pathToFileURL(js).href)).default;
const builds = [{ name: "this build", create: await load(moduleJs) }];
if (baselineJs) builds.unshift({ name: "baseline", create: await load(baselineJs) });

// Best-of-N parse time and a digest of everything the parser returns.
async function measure(create, bytes) {
  let best = Infinity;
  let digest = "no mesh";
  let triangles = 0;
  for (let r = 0; r < runs; r++) {
    const Open3SDCM = await create({ print: () => {}, printErr: () => {} });
    const parser = new Open3SDCM.DCMParser();
    const t0 = performance.now();
    parser.parseBytes(bytes);
    best = Math.min(best, performance.now() - t0);
    if (parser.hasMesh()) {
      const hash = crypto.createHash("sha256");
      for (const view of [parser.vertices(), parser.triangles(), parser.uv(), parser.textureImage()]) {
        hash.update(Buffer.from(view.buffer, view.byteOffset, view.byteLength));
      }
      digest = `${hash.digest("hex")}/${parser.baseColor()}`;
      triangles = parser.triangleCount();
    }
    parser.delete();
  }
  return { best, digest, triangles };
}

const ms = (x) => `${x.toFixed(0)} ms`.padStart(9);
console.log(baselineJs
    ? `${"file".padEnd(44)} ${"triangles".padStart(9)} ${"baseline".padStart(9)} ${"this".padStart(9)}  speed-up  output`
    : `${"file".padEnd(44)} ${"triangles".padStart(9)} ${"time".padStart(9)}`);
const different = [];
for (const file of files) {
  const bytes = new Uint8Array(fs.readFileSync(file));
  const results = [];
  for (const build of builds) results.push(await measure(build.create, bytes));
  const name = path.relative(repoRoot, path.resolve(file)).replaceAll("\\", "/");
  const tri = `${(results.at(-1).triangles / 1000).toFixed(0)}k`.padStart(9);
  if (!baselineJs) {
    console.log(`${name.padEnd(44)} ${tri} ${ms(results[0].best)}`);
    continue;
  }
  const same = results[0].digest === results[1].digest;
  if (!same) different.push(name);
  const speedup = `${(results[0].best / results[1].best).toFixed(1)}x`.padStart(8);
  console.log(`${name.padEnd(44)} ${tri} ${ms(results[0].best)} ${ms(results[1].best)}  ${speedup}  ${same ? "identical" : "DIFFERENT"}`);
}

if (different.length) {
  console.error(`\nFAIL: the two builds decode ${different.length} file(s) differently: ${different.join(", ")}`);
  process.exit(1);
}
console.log(baselineJs ? "\nall outputs identical" : "");
