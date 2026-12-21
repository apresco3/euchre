import type { HandState, Seat } from "../engine/hand";
import type { MatchState } from "../engine/match";
import { type AnalysisOptions, type HandReview, analyzeHand } from "./analyze";

/** One finished hand to review. Jobs are handled one at a time, in the order they arrive. */
export interface AnalysisRequest {
  readonly type: "hand";
  readonly id: number;
  readonly match: Pick<MatchState, "seed" | "rules">;
  readonly handNumber: number;
  readonly finished: HandState;
  readonly seat: Seat;
  readonly options: AnalysisOptions;
}

export type AnalysisMessage =
  /** One more of the job's decisions has been reviewed. */
  | { readonly type: "progress"; readonly id: number }
  | { readonly type: "hand"; readonly id: number; readonly review: HandReview }
  | { readonly type: "error"; readonly id: number; readonly error: string };

/** Reviews hands off the main thread, as they finish and after the match. */
const scope = self as unknown as {
  onmessage: ((event: MessageEvent<AnalysisRequest>) => void) | null;
  postMessage(message: AnalysisMessage): void;
};

// Each job runs to completion inside its message handler, so the worker's own
// message queue keeps the jobs in order.
scope.onmessage = ({ data }) => {
  const { id } = data;
  try {
    const review = analyzeHand(data.match, data.handNumber, data.finished, data.seat, data.options, () =>
      scope.postMessage({ type: "progress", id }),
    );
    scope.postMessage({ type: "hand", id, review });
  } catch (error) {
    scope.postMessage({ type: "error", id, error: error instanceof Error ? error.message : String(error) });
  }
};
