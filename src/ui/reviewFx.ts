import { SPEED_FACTORS, loadSettings } from "./settings";
import { playSound } from "./sound";

/**
 * The review's small celebrations: the accuracy count-up, the pop of a grade
 * mark as it first appears and the burst on a Great move. All of it is DOM and
 * CSS (nothing here changes the table, so there is nothing to `invalidate()`),
 * and all of it stays still for prefers-reduced-motion and the Instant speed.
 */

/** The animation speed multiplier from settings (1 is normal), or 0 when motion should be skipped. */
export function motionFactor(): number {
  if (typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches) return 0;
  const factor = SPEED_FACTORS[loadSettings().speed];
  return factor <= SPEED_FACTORS.instant ? 0 : factor;
}

/** Counts a figure up from 0 to `to`, writing `format(value)` into `node`. Ends on the exact final text. */
export function countUp(node: HTMLElement, to: number, format: (n: number) => string, duration = 900): void {
  const factor = motionFactor();
  node.textContent = format(to);
  if (factor === 0 || to <= 0) return;
  const total = duration * factor;
  const start = performance.now();
  node.textContent = format(0);
  const tick = (now: number) => {
    if (!node.isConnected) return;
    const t = Math.min(1, (now - start) / total);
    const eased = 1 - Math.pow(1 - t, 3);
    node.textContent = format(t >= 1 ? to : Math.round(to * eased));
    if (t < 1) requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}

/** Pops a grade mark in; `delay` staggers a few of them. */
export function popIn(mark: HTMLElement, delay = 0): void {
  const factor = motionFactor();
  if (factor === 0) return;
  mark.style.setProperty("--fx", String(factor));
  mark.style.setProperty("--pop-delay", `${Math.round(delay * factor)}ms`);
  mark.classList.add("pop-in");
  mark.addEventListener("animationend", () => mark.classList.remove("pop-in"), { once: true });
}

const SPARKS = 8;

/** A brief glow and burst around a Great move's mark, with a soft sound when sounds are on. */
export function celebrate(badge: HTMLElement | null): void {
  if (!badge) return;
  playSound("collect");
  const factor = motionFactor();
  if (factor === 0) return;
  badge.style.setProperty("--fx", String(factor));
  const burst = document.createElement("span");
  burst.className = "great-burst";
  burst.setAttribute("aria-hidden", "true");
  for (let i = 0; i < SPARKS; i++) {
    const spark = document.createElement("span");
    spark.style.setProperty("--angle", `${(360 / SPARKS) * i + 11}deg`);
    burst.append(spark);
  }
  badge.append(burst);
  badge.classList.add("celebrating");
  window.setTimeout(() => {
    burst.remove();
    badge.classList.remove("celebrating");
  }, 1100 * factor);
}
