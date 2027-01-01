// Generates tests/fixtures/tiny-pkg.tgz — a deterministic tiny fake npm package
// used by the offline test suite (registry client is stubbed with this file).
// Run once: node tests/fixtures/build-fixture.mjs
import { gzipSync } from "node:zlib";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));

// Deterministic "heavy" module source (~30KB) — fixed loop, no randomness.
let heavy = `import { dep } from 'tiny-dep';\nconst WORDS = [\n`;
for (let i = 0; i < 700; i++) {
  heavy += `  "item-${i}-${"x".repeat(24)}",\n`;
}
heavy += `];\nexport function heavy(n = 8) {\n  let acc = "";\n  for (let i = 0; i < n; i++) acc += WORDS[i % WORDS.length] + dep(i);\n  return acc;\n}\n`;

const files = {
  "package/package.json": JSON.stringify(
    {
      name: "tiny-example-pkg",
      version: "1.4.2",
      description: "unbundler test fixture",
      type: "module",
      main: "index.js",
      exports: { ".": "./index.js" },
      dependencies: { "tiny-dep": "^1.0.0" },
    },
    null,
    2,
  ) + "\n",
  "package/index.js": `export { heavy } from "./heavy.js";\nexport { light } from "./light.js";\nexport default light;\n`,
  "package/heavy.js": heavy,
  "package/light.js": `export function light(n = 1) {\n  return n + 1;\n}\n`,
  // Deliberately NOT imported by index.js — must not appear in the bundle treemap.
  "package/unused.js": `export const unused = "this module is dead weight in the tarball, not in the bundle";\n`,
  "package/README.md": "# tiny-example-pkg\n\nfixture package for unbundler tests.\n",
  "package/logo.png": new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...new Uint8Array(120)]),
};

function tarHeader(name, size, typeflag) {
  const buf = new Uint8Array(512);
  const enc = new TextEncoder();
  buf.set(enc.encode(name), 0);
  const octal = (offset, length, value) => {
    const text = value.toString(8).padStart(length - 1, "0") + "\0";
    buf.set(enc.encode(text), offset);
  };
  octal(100, 8, 0o644);
  octal(108, 8, 0);
  octal(116, 8, 0);
  octal(124, 12, size);
  octal(136, 12, 0);
  buf.set(enc.encode("        "), 148);
  buf[156] = typeflag.charCodeAt(0);
  buf.set(enc.encode("ustar\0"), 257);
  buf.set(enc.encode("00"), 263);
  let sum = 0;
  for (const byte of buf) sum += byte;
  octal(148, 8, sum);
  return buf;
}

const blocks = [];
blocks.push(tarHeader("package/", 0, "5"));
for (const [name, content] of Object.entries(files)) {
  const bytes = typeof content === "string" ? new TextEncoder().encode(content) : content;
  blocks.push(tarHeader(name, bytes.length, "0"));
  const paddedSize = Math.ceil(bytes.length / 512) * 512;
  const paddedBlock = new Uint8Array(paddedSize);
  paddedBlock.set(bytes, 0);
  blocks.push(paddedBlock);
}
blocks.push(new Uint8Array(1024));

const total = blocks.reduce((sum, block) => sum + block.length, 0);
const archive = new Uint8Array(total);
let at = 0;
for (const block of blocks) {
  archive.set(block, at);
  at += block.length;
}

const tgz = gzipSync(archive, { level: 9 });
writeFileSync(path.join(here, "tiny-pkg.tgz"), tgz);
console.log(`wrote tests/fixtures/tiny-pkg.tgz (${tgz.length} bytes, tar ${total} bytes)`);
