/**
 * The Hand lab's engine: a position set up by hand, every option played out
 * on many deals, in expected points and in the chance of winning the game.
 * No screen here; see README.md ("Hand lab") for what the numbers mean and
 * where they are weak.
 */
export * from "./position";
export * from "./equity";
export * from "./evaluate";
export * from "./code";
export { type LabRun, type LabRunOptions, type LabWorker, reached, startLab } from "./client";
export { type FaceUpLine, type FaceUpSolution, solveFaceUp } from "./faceUp";
