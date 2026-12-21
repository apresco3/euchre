import type { Action, HandState } from "../engine/hand";
import type { AnalysisOptions, DecisionReview, ReviewProgress } from "./analyze";
import { answer } from "./respond";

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
  /** What a first look at this decision already worked out (see reviewInStages), to carry on from. */
  readonly progress?: ReviewProgress;
}

export type AnalysisMessage =
  | { readonly type: "decision"; readonly id: number; readonly review: DecisionReview; /** With a provisional review: what to send back to have it finished. */ readonly progress?: ReviewProgress }
  | { readonly type: "error"; readonly id: number; readonly error: string };

/** Reviews decisions off the main thread. The page runs several of these side by side. */
const scope = self as unknown as {
  onmessage: ((event: MessageEvent<AnalysisRequest>) => void) | null;
  postMessage(message: AnalysisMessage): void;
};

scope.onmessage = ({ data }) => scope.postMessage(answer(data));
