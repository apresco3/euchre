/** Quiet table sounds made with WebAudio (no audio files). Off unless turned on in settings. */

let enabled = false;
let ctx: AudioContext | null = null;
let noise: AudioBuffer | null = null;

export function setSoundEnabled(on: boolean): void {
  enabled = on;
  // Browsers only let sound start from a tap or key press; turning the setting on is one.
  if (on) void audio()?.resume();
}

function audio(): AudioContext | null {
  if (ctx) return ctx;
  try {
    ctx = new AudioContext();
    noise = ctx.createBuffer(1, ctx.sampleRate * 0.3, ctx.sampleRate);
    const data = noise.getChannelData(0);
    for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
  } catch {
    ctx = null;
  }
  return ctx;
}

/** A burst of filtered noise: the sound of a card on felt. */
function brush(frequency: number, length: number, volume: number, delay = 0): void {
  const ac = audio();
  if (!ac || !noise || ac.state !== "running") return;
  const at = ac.currentTime + delay;
  const source = ac.createBufferSource();
  source.buffer = noise;
  const filter = ac.createBiquadFilter();
  filter.type = "bandpass";
  filter.frequency.value = frequency;
  filter.Q.value = 0.8;
  const gain = ac.createGain();
  gain.gain.setValueAtTime(0, at);
  gain.gain.linearRampToValueAtTime(volume, at + 0.004);
  gain.gain.exponentialRampToValueAtTime(0.0001, at + length);
  source.connect(filter).connect(gain).connect(ac.destination);
  source.start(at, Math.random() * 0.1, length + 0.02);
}

export type Sound = "card" | "collect" | "deal";

export function playSound(sound: Sound): void {
  if (!enabled) return;
  switch (sound) {
    case "card":
      brush(2200, 0.07, 0.16);
      break;
    case "collect":
      brush(1200, 0.16, 0.1);
      brush(1500, 0.12, 0.07, 0.07);
      break;
    case "deal":
      for (let i = 0; i < 6; i++) brush(2600, 0.05, 0.07, i * 0.09);
      break;
  }
}
