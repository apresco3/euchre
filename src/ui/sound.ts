/**
 * Quiet table sounds made with WebAudio (no audio files). Off unless turned on in settings.
 *
 * Every sound is a short list of voices of three kinds: a brush (filtered noise: a card on felt), a bell
 * (a sine with a quick start and a long fade) and a thump (a low sine that drops in pitch: a hand on the
 * table). The routine sounds are brushes; the game's few big moments (see table/moments.ts) each have a
 * small figure of bells of their own, rising for the ones that go your way and one or two low notes
 * for the ones that don't. The levels are set so that the celebrations sit a little above the cards and
 * well below full scale even when several overlap (`measureSounds` gives the numbers).
 */

let enabled = false;
/** Short vibrations with the big moments, on devices that have them. Follows the sound setting unless set apart. */
let haptics: boolean | null = null;
let ctx: AudioContext | null = null;
const noises = new WeakMap<BaseAudioContext, AudioBuffer>();

export function setSoundEnabled(on: boolean): void {
  enabled = on;
  // Browsers only let sound start from a tap or key press; turning the setting on is one.
  if (on) void audio()?.resume();
}

/** Turns vibration on or off by itself; null (the start) has it follow the sound setting. */
export function setHapticsEnabled(on: boolean | null): void {
  haptics = on;
}

function audio(): AudioContext | null {
  if (ctx) return ctx;
  try {
    ctx = new AudioContext();
  } catch {
    ctx = null;
  }
  return ctx;
}

function noiseOf(ac: BaseAudioContext): AudioBuffer {
  let noise = noises.get(ac);
  if (!noise) {
    noise = ac.createBuffer(1, Math.ceil(ac.sampleRate * 0.3), ac.sampleRate);
    const data = noise.getChannelData(0);
    for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
    noises.set(ac, noise);
  }
  return noise;
}

type Voice =
  /** A burst of filtered noise: the sound of a card on felt. */
  | { readonly kind: "brush"; readonly f: number; readonly len: number; readonly vol: number; readonly at?: number }
  /** A soft bell note. `shine` adds a quieter, shorter octave over it. */
  | { readonly kind: "bell"; readonly f: number; readonly len: number; readonly vol: number; readonly at?: number; readonly shine?: number }
  /** A soft low knock: a sine that falls in pitch. */
  | { readonly kind: "thump"; readonly f: number; readonly len: number; readonly vol: number; readonly at?: number };

const brush = (f: number, len: number, vol: number, at = 0): Voice => ({ kind: "brush", f, len, vol, at });
const bell = (f: number, len: number, vol: number, at = 0, shine = 0): Voice => ({ kind: "bell", f, len, vol, at, shine });
const thump = (f: number, len: number, vol: number, at = 0): Voice => ({ kind: "thump", f, len, vol, at });

export type Sound =
  | "card"
  | "collect"
  | "deal"
  | "tick"
  | "unlock"
  | "up"
  | "knock"
  | "said"
  | "trump"
  | "alone"
  | "euchre"
  | "march"
  | "loner"
  | "win"
  | "best"
  | "against"
  | "lose";

// Notes, in hertz.
const A3 = 220, D4 = 293.66, G4 = 392, A4 = 440, C5 = 523.25, E5 = 659.25, G5 = 783.99, B5 = 987.77, C6 = 1046.5, D6 = 1174.66, E6 = 1318.51, G6 = 1567.98;

export const SOUNDS: Record<Sound, readonly Voice[]> = {
  // The routine sounds: a card laid, a trick gathered, the deal, a switch thrown.
  card: [brush(2200, 0.07, 0.16)],
  collect: [brush(1200, 0.16, 0.1), brush(1500, 0.12, 0.07, 0.07)],
  deal: Array.from({ length: 6 }, (_, i) => brush(2600, 0.05, 0.07, i * 0.09)),
  tick: [brush(3200, 0.03, 0.06)],
  // A pass: two soft knocks on the table, as players do.
  knock: [thump(150, 0.06, 0.1), thump(140, 0.06, 0.085, 0.12)],
  // Somebody at a friends' table has said something: one small, short note.
  said: [bell(C6, 0.22, 0.035)],
  // Two notes up: a badge. One: the rating counting up.
  unlock: [bell(G5, 0.5, 0.07), bell(D6, 0.7, 0.06, 0.11)],
  up: [bell(880, 0.35, 0.05)],
  // Trump is named: the suit settles on the table. Alone: lower, an open fifth left hanging.
  trump: [thump(120, 0.14, 0.1), bell(G4, 0.5, 0.045, 0.02)],
  alone: [thump(98, 0.2, 0.13), bell(D4, 0.7, 0.05, 0.02), bell(A4, 0.9, 0.045, 0.16)],
  // You euchre them: a quick snap and two bright notes up a fifth.
  euchre: [brush(1800, 0.05, 0.09), bell(E5, 0.4, 0.075, 0.02, 0.3), bell(B5, 0.75, 0.07, 0.13, 0.3)],
  // A march: all five tricks, five soft steps, with three notes up the chord over them.
  march: [
    ...Array.from({ length: 5 }, (_, i) => brush(1500 + i * 160, 0.05, 0.05, i * 0.075)),
    bell(C5, 0.4, 0.06, 0.0),
    bell(E5, 0.4, 0.06, 0.15),
    bell(G5, 0.8, 0.07, 0.3, 0.3),
  ],
  // A loner made: four notes for four points, the last one held, over a low octave.
  loner: [thump(110, 0.2, 0.11), bell(C5 / 2, 1.3, 0.04), bell(C5, 0.4, 0.06, 0.02), bell(E5, 0.4, 0.06, 0.14), bell(G5, 0.45, 0.065, 0.26), bell(C6, 1.2, 0.075, 0.4, 0.35)],
  // The match is yours: a chord, then two notes rising out of it.
  win: [
    thump(98, 0.24, 0.11),
    bell(G4, 1.5, 0.05),
    bell(C5, 1.5, 0.05, 0.03),
    bell(E5, 1.5, 0.05, 0.06),
    bell(G5, 0.7, 0.06, 0.42, 0.3),
    bell(C6, 0.8, 0.065, 0.62, 0.3),
    bell(E6, 1.5, 0.06, 0.84, 0.35),
  ],
  // A new best: a small high sparkle.
  best: [bell(D6, 0.35, 0.045), bell(G6, 0.7, 0.045, 0.09), bell(D6 * 2, 0.5, 0.02, 0.18)],
  // A hand that went against you: one soft low note. The match lost: two, falling.
  against: [bell(A3, 0.8, 0.055)],
  lose: [bell(D4, 0.8, 0.05), bell(A3, 1.2, 0.055, 0.26)],
};

/** Schedules one sound's voices on a context, starting at `at` seconds, into `out`. */
function schedule(ac: BaseAudioContext, out: AudioNode, sound: Sound, at: number): void {
  for (const v of SOUNDS[sound]) {
    const t = at + (v.at ?? 0);
    const gain = ac.createGain();
    gain.gain.setValueAtTime(0, t);
    gain.connect(out);
    if (v.kind === "brush") {
      const source = ac.createBufferSource();
      source.buffer = noiseOf(ac);
      const filter = ac.createBiquadFilter();
      filter.type = "bandpass";
      filter.frequency.value = v.f;
      filter.Q.value = 0.8;
      gain.gain.linearRampToValueAtTime(v.vol, t + 0.004);
      gain.gain.exponentialRampToValueAtTime(0.0001, t + v.len);
      source.connect(filter).connect(gain);
      source.start(t, Math.random() * 0.1, v.len + 0.02);
    } else if (v.kind === "bell") {
      const tone = ac.createOscillator();
      tone.type = "sine";
      tone.frequency.value = v.f;
      gain.gain.linearRampToValueAtTime(v.vol, t + 0.012);
      gain.gain.exponentialRampToValueAtTime(0.0001, t + v.len);
      tone.connect(gain);
      tone.start(t);
      tone.stop(t + v.len + 0.02);
      if (v.shine) {
        const over = ac.createOscillator();
        over.type = "sine";
        over.frequency.value = v.f * 2;
        const overGain = ac.createGain();
        overGain.gain.setValueAtTime(0, t);
        overGain.gain.linearRampToValueAtTime(v.vol * v.shine, t + 0.008);
        overGain.gain.exponentialRampToValueAtTime(0.0001, t + v.len * 0.45);
        over.connect(overGain).connect(out);
        over.start(t);
        over.stop(t + v.len * 0.45 + 0.02);
      }
    } else {
      const tone = ac.createOscillator();
      tone.type = "sine";
      tone.frequency.setValueAtTime(v.f * 1.6, t);
      tone.frequency.exponentialRampToValueAtTime(v.f, t + v.len * 0.5);
      gain.gain.linearRampToValueAtTime(v.vol, t + 0.006);
      gain.gain.exponentialRampToValueAtTime(0.0001, t + v.len);
      tone.connect(gain);
      tone.start(t);
      tone.stop(t + v.len + 0.02);
    }
  }
}

/** Plays a sound, `delay` seconds from now, if sounds are on. */
export function playSound(sound: Sound, delay = 0): void {
  if (!enabled) return;
  const ac = audio();
  if (!ac || ac.state !== "running") return;
  schedule(ac, ac.destination, sound, ac.currentTime + delay);
}

/**
 * A short vibration, where the device has one (Android; an iPhone ignores it): only with sounds on, or
 * with vibration turned on by itself (`setHapticsEnabled`). Never more than a few tens of milliseconds.
 */
export function buzz(pattern: number | readonly number[]): void {
  if (!(haptics ?? enabled)) return;
  try {
    navigator.vibrate?.(typeof pattern === "number" ? pattern : [...pattern]);
  } catch {
    // No vibration here.
  }
}

/** How long a sound lasts, in seconds, from its voices. */
export function soundLength(sound: Sound): number {
  return Math.max(...SOUNDS[sound].map((v) => (v.at ?? 0) + v.len));
}

/**
 * Renders every sound offline and measures it: its length, its peak and its loudness (the root mean
 * square over its loudest 100 ms), both as a share of full scale. For tuning the levels against each
 * other without a pair of ears; nothing in the game calls it.
 */
export async function measureSounds(): Promise<Record<string, { seconds: number; peak: number; rms: number }>> {
  const out: Record<string, { seconds: number; peak: number; rms: number }> = {};
  for (const sound of Object.keys(SOUNDS) as Sound[]) {
    const seconds = soundLength(sound);
    const rate = 44100;
    const ac = new OfflineAudioContext(1, Math.ceil((seconds + 0.1) * rate), rate);
    schedule(ac, ac.destination, sound, 0);
    const data = (await ac.startRendering()).getChannelData(0);
    let peak = 0;
    for (const x of data) peak = Math.max(peak, Math.abs(x));
    const window = Math.round(rate * 0.1);
    let sum = 0;
    let loudest = 0;
    for (let i = 0; i < data.length; i++) {
      sum += data[i]! ** 2;
      if (i >= window) sum -= data[i - window]! ** 2;
      loudest = Math.max(loudest, sum);
    }
    out[sound] = { seconds: Number(seconds.toFixed(2)), peak: Number(peak.toFixed(3)), rms: Number(Math.sqrt(loudest / window).toFixed(4)) };
  }
  return out;
}
