/**
 * Minimal tar writer for tests: builds tar archives (and .tgz payloads) from
 * entry specs, including deliberately hostile ones (zip-slip paths, symlinks).
 * Mirrors the parser in src/lib/tar.ts.
 */
import { gzipSync } from "node:zlib";

export interface TarSpec {
  path: string;
  content?: string | Uint8Array;
  type?: "file" | "dir" | "symlink";
  linkname?: string;
}

function header(name: string, size: number, typeflag: string, linkname = ""): Uint8Array {
  return tarHeader(name, size, typeflag, linkname);
}

/** Raw ustar header (also used by tests that assemble custom archives). */
export function tarHeader(name: string, size: number, typeflag: string, linkname = ""): Uint8Array {
  const buf = new Uint8Array(512);
  const enc = new TextEncoder();
  const nameBytes = enc.encode(name);
  if (nameBytes.length > 100) throw new Error(`test tar name too long: ${name}`);
  buf.set(nameBytes, 0);
  writeOctal(buf, 100, 8, 0o644); // mode
  writeOctal(buf, 108, 8, 0); // uid
  writeOctal(buf, 116, 8, 0); // gid
  writeOctal(buf, 124, 12, size); // size
  writeOctal(buf, 136, 12, 0); // mtime
  buf.set(enc.encode("        "), 148); // checksum placeholder (spaces)
  buf[156] = typeflag.charCodeAt(0);
  buf.set(enc.encode(linkname), 157);
  buf.set(enc.encode("ustar\0"), 257);
  buf.set(enc.encode("00"), 263);
  let sum = 0;
  for (const byte of buf) sum += byte;
  writeOctal(buf, 148, 8, sum);
  return buf;
}

function writeOctal(buf: Uint8Array, offset: number, length: number, value: number): void {
  const text = value.toString(8).padStart(length - 1, "0") + "\0";
  buf.set(new TextEncoder().encode(text), offset);
}

export function makeTar(entries: TarSpec[]): Uint8Array {
  const blocks: Uint8Array[] = [];
  for (const entry of entries) {
    const typeflag = entry.type === "dir" ? "5" : entry.type === "symlink" ? "2" : "0";
    const content = typeof entry.content === "string" ? new TextEncoder().encode(entry.content) : entry.content ?? new Uint8Array(0);
    if (entry.type === "dir") {
      blocks.push(header(entry.path.endsWith("/") ? entry.path : `${entry.path}/`, 0, "5"));
      continue;
    }
    blocks.push(header(entry.path, content.length, typeflag, entry.linkname));
    blocks.push(padded(content));
  }
  blocks.push(new Uint8Array(1024)); // two zero blocks: end of archive
  const total = blocks.reduce((sum, block) => sum + block.length, 0);
  const archive = new Uint8Array(total);
  let at = 0;
  for (const block of blocks) {
    archive.set(block, at);
    at += block.length;
  }
  return archive;
}

function padded(content: Uint8Array): Uint8Array {
  const paddedSize = Math.ceil(content.length / 512) * 512;
  const out = new Uint8Array(paddedSize);
  out.set(content, 0);
  return out;
}

export function gz(archive: Uint8Array): Uint8Array {
  return gzipSync(archive, { level: 9 });
}
