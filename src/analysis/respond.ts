import { reviewInStages } from "./analyze";
import type { AnalysisMessage, AnalysisRequest } from "./analysis.worker";

/** A worker's answer to one request. Apart from the worker itself, so that it can be run (and timed) without one. */
export function answer(request: AnalysisRequest): AnalysisMessage {
  const { id } = request;
  try {
    const { review, progress } = reviewInStages(request.before, request.chosen, request.step, request.options, request.seed, request.progress);
    return { type: "decision", id, review, ...(progress ? { progress } : {}) };
  } catch (error) {
    return { type: "error", id, error: error instanceof Error ? error.message : String(error) };
  }
}
