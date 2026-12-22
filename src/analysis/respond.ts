import { reviewInStages } from "./analyze";
import type { AnalysisMessage, WorkerRequest } from "./analysis.worker";
import { dealValue } from "./dealValue";

/** A worker's answer to one request. Apart from the worker itself, so that it can be run (and timed) without one. */
export function answer(request: WorkerRequest): AnalysisMessage {
  const { id } = request;
  try {
    if (request.type === "deal") return { type: "deal", id, deal: dealValue(request.start, request.seed, request.playouts) };
    const { review, progress } = reviewInStages(request.before, request.chosen, request.step, request.options, request.seed, request.progress, request.scores);
    return { type: "decision", id, review, ...(progress ? { progress } : {}) };
  } catch (error) {
    return { type: "error", id, error: error instanceof Error ? error.message : String(error) };
  }
}
