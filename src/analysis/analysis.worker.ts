import type { Action, HandState } from "../engine/hand";
import { type AnalysisOptions, type DecisionReview, reviewDecision } from "./analyze";

/** One decision to review: the hand just before it and what was done. */
export interface AnalysisRequest {
  readonly type: "decision";
  readonly id: number;
  readonly before: HandState;
  readonly chosen: Action;
  /** Index of the action in the hand's log. */
  readonly step: number;
  readonly options: AnalysisOptions;
  readonly seed: number;
}

export type AnalysisMessage =
  | { readonly type: "decision"; readonly id: number; readonly review: DecisionReview }
  | { readonly type: "error"; readonly id: number; readonly error: string };

/** Reviews decisions off the main thread. The page runs several of these side by side. */
const scope = self as unknown as {
  onmessage: ((event: MessageEvent<AnalysisRequest>) => void) | null;
  postMessage(message: AnalysisMessage): void;
};

scope.onmessage = ({ data }) => {
  const { id } = data;
  try {
    scope.postMessage({ type: "decision", id, review: reviewDecision(data.before, data.chosen, data.step, data.options, data.seed) });
  } catch (error) {
    scope.postMessage({ type: "error", id, error: error instanceof Error ? error.message : String(error) });
  }
};
