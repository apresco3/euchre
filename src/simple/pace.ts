/** Who called trump: how long it is up in the middle of the table, and then to get to the caller's name. */
export const CALLED = { up: 2300, away: 500 } as const;
/** How long the way there itself takes: a little less, so that it has arrived before anything else happens. */
export const GLIDE = 450;

/** Waits `ms`, or until `tapped` says that something that happened on `target` was a tap to go on. */
export function waitOrTap(ms: number, target: EventTarget, tapped: (event: Event) => boolean): Promise<void> {
  return new Promise((done) => {
    const kinds = ["pointerdown", "keydown"];
    const end = () => {
      clearTimeout(timer);
      for (const kind of kinds) target.removeEventListener(kind, hear);
      done();
    };
    const hear = (event: Event) => {
      if (tapped(event)) end();
    };
    const timer = setTimeout(end, ms);
    for (const kind of kinds) target.addEventListener(kind, hear);
  });
}
