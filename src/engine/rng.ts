/** Small seeded PRNG (mulberry32): same seed, same sequence. Returns floats in [0, 1). */
export function createRng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Mixes two integers into a new 32-bit seed. */
export function mixSeed(a: number, b: number): number {
  let h = (Math.imul(a >>> 0, 0x9e3779b1) ^ (b >>> 0)) >>> 0;
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b) >>> 0;
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35) >>> 0;
  return (h ^ (h >>> 16)) >>> 0;
}

/** Fisher–Yates shuffle into a new array. */
export function shuffle<T>(items: readonly T[], rng: () => number): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  return out;
}

/** The ChaCha20 block function (RFC 8439): sixteen 32-bit words from a 256-bit key, a counter and a nonce. */
export function chachaBlock(key: readonly number[], counter: number, nonce: readonly [number, number, number]): number[] {
  const start = [0x61707865, 0x3320646e, 0x79622d32, 0x6b206574, ...key, counter, ...nonce].map((n) => n >>> 0);
  const x = [...start];
  const quarter = (a: number, b: number, c: number, d: number) => {
    const mix = (to: number, add: number, turn: number, by: number) => {
      x[to] = (x[to]! + x[add]!) >>> 0;
      const t = x[turn]! ^ x[to]!;
      x[turn] = ((t << by) | (t >>> (32 - by))) >>> 0;
    };
    mix(a, b, d, 16);
    mix(c, d, b, 12);
    mix(a, b, d, 8);
    mix(c, d, b, 7);
  };
  for (let round = 0; round < 10; round++) {
    quarter(0, 4, 8, 12);
    quarter(1, 5, 9, 13);
    quarter(2, 6, 10, 14);
    quarter(3, 7, 11, 15);
    quarter(0, 5, 10, 15);
    quarter(1, 6, 11, 12);
    quarter(2, 7, 8, 13);
    quarter(3, 4, 9, 14);
  }
  return x.map((n, i) => (n + start[i]!) >>> 0);
}

/** Random floats in [0, 1) from a secret key: what has been drawn says nothing about the key, nor about any other `stream`. */
export function createKeyedRng(key: readonly number[], stream: number): () => number {
  let block: number[] = [];
  let counter = 0;
  return () => {
    if (block.length === 0) block = chachaBlock(key, counter++, [stream, 0, 0]);
    return block.shift()! / 4294967296;
  };
}
