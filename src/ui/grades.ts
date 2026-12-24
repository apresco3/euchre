import type { Grade } from "../analysis/analyze";

/** The colours and signs of the grades, apart from the review's screens: the game shows them too (game/feedback.ts). */
export const GRADE_COLORS: Record<Grade, string> = {
  great: "#4fa6e3",
  best: "#6dbb4f",
  good: "#98b97f",
  inaccuracy: "#e3bd3d",
  mistake: "#e8893a",
  blunder: "#dc4148",
  forced: "#8b8b8b",
};

export const GRADE_GLYPHS: Record<Grade, string> = {
  great: "!",
  best: "★",
  good: "✓",
  inaccuracy: "?!",
  mistake: "?",
  blunder: "??",
  forced: "→",
};
