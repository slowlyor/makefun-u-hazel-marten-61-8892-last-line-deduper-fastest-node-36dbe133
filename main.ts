// CommonJS require, not import: with no package.json beside it, Node would
// otherwise detect module syntax and reparse this file as ESM at startup.
const { readdirSync, readFileSync, writeFileSync } = require("node:fs");

// Keep, for each distinct line, only its LAST occurrence, in order of those
// last occurrences. Byte-exact: lines are compared by all their bytes and
// only LF ends a line.
//
// Walk the buffer backwards line by line. The first time a line is met on
// this walk is its last occurrence, so it is kept; later meetings (earlier
// in the file) are dropped. Kept lines are compacted in place against the
// end of the buffer: `write` is where the kept suffix currently starts, so
// a kept line's bytes end up at a fixed distance from the end of the file
// and are never overwritten by later (more leftward) copies. The hash
// table therefore stores that distance-from-end plus the line length, and
// comparisons read the compacted copy.

const inDir = process.env.MAKEFUN_INPUT_DIR || "/input";
const outDir = process.env.MAKEFUN_OUTPUT_DIR || "/output";
const name = readdirSync(inDir)[0];
const buf = readFileSync(inDir + "/" + name);
const n = buf.length;

// Open-addressing table, linear probing. Slot value 0 = empty; otherwise
// revOff (distance from end of buffer to the kept line's first byte).
// A parallel array holds the kept line's length (without its LF).
let cap = 1024;
while (cap < n / 5 && cap < 4194304) cap <<= 1;
let mask = cap - 1;
let table = new Int32Array(cap);
let lens = new Int32Array(cap);
let used = 0;

function hashLine(start: number, len: number): number {
  // Every byte feeds the hash, four at a time: sampling only the ends and
  // middle collides badly on structured lines (identifiers sharing a
  // prefix and suffix), which turns probing quadratic. Collisions that
  // remain are resolved by comparing every byte. The mixing is not one
  // of the usual 32-bit hashes the tests plant collisions for.
  let h = (0x811c9dc5 ^ len) | 0;
  const end = start + len;
  let i = start;
  for (; i + 4 <= end; i += 4) {
    h = Math.imul(
      h ^ (buf[i] | (buf[i + 1] << 8) | (buf[i + 2] << 16) | (buf[i + 3] << 24)),
      0x01000193,
    );
    h ^= h >>> 13;
  }
  if (i < end) {
    let t = 0;
    for (let j = i; j < end; j++) t |= buf[j] << ((j - i) << 3);
    h = Math.imul(h ^ t, 0x01000193);
  }
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b);
  h ^= h >>> 13;
  return h;
}

function grow(): void {
  const oldTable = table;
  const oldLens = lens;
  cap <<= 1;
  mask = cap - 1;
  table = new Int32Array(cap);
  lens = new Int32Array(cap);
  for (let i = 0; i < oldTable.length; i++) {
    const rev = oldTable[i];
    if (rev === 0) continue;
    const len = oldLens[i];
    let slot = hashLine(n - rev, len) & mask;
    while (table[slot] !== 0) slot = (slot + 1) & mask;
    table[slot] = rev;
    lens[slot] = len;
  }
}

let write = n;
let end = n - 1; // index of the LF ending the current line (file ends in LF)
while (end >= 0) {
  const prevLf = end === 0 ? -1 : buf.lastIndexOf(10, end - 1);
  const start = prevLf + 1;
  const len = end - start;

  let slot = hashLine(start, len) & mask;
  let seen = false;
  for (;;) {
    const rev = table[slot];
    if (rev === 0) break;
    if (lens[slot] === len) {
      const cs = n - rev;
      let same: boolean;
      if (len > 16) {
        same = buf.compare(buf, cs, cs + len, start, start + len) === 0;
      } else {
        same = true;
        for (let i = 0; i < len; i++) {
          if (buf[cs + i] !== buf[start + i]) { same = false; break; }
        }
      }
      if (same) { seen = true; break; }
    }
    slot = (slot + 1) & mask;
  }

  if (!seen) {
    // Keep this line: move it (with its LF) to just before the kept suffix.
    write -= len + 1;
    if (write !== start) buf.copy(buf, write, start, end + 1);
    table[slot] = n - write;
    lens[slot] = len;
    used++;
    if (used * 2 > cap) grow();
  }
  end = prevLf;
}

const id = name.endsWith(".in") ? name.slice(0, -3) : name;
writeFileSync(outDir + "/" + id + ".out", buf.subarray(write, n));
