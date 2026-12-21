import type { Seat } from "../engine/hand";
import type { MatchState } from "../engine/match";
import { type AnalysisOptions, type GameReview, analyzeMatch } from "./analyze";

export interface AnalysisRequest {
  readonly match: MatchState;
  readonly seat: Seat;
  readonly options: AnalysisOptions;
}

export type AnalysisMessage =
  | { readonly type: "progress"; readonly done: number; readonly total: number }
  | { readonly type: "done"; readonly review: GameReview }
  | { readonly type: "error"; readonly error: string };

/** Runs the post-game review off the main thread, reporting progress. */
const scope = self as unknown as {
  onmessage: ((event: MessageEvent<AnalysisRequest>) => void) | null;
  postMessage(message: AnalysisMessage): void;
};

scope.onmessage = ({ data }) => {
  try {
    const review = analyzeMatch(data.match, data.seat, data.options, (done, total) =>
      scope.postMessage({ type: "progress", done, total }),
    );
    scope.postMessage({ type: "done", review });
  } catch (error) {
    scope.postMessage({ type: "error", error: error instanceof Error ? error.message : String(error) });
  }
};
