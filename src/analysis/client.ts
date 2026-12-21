import type { Seat } from "../engine/hand";
import type { MatchState } from "../engine/match";
import { type AnalysisOptions, DEFAULT_ANALYSIS, type GameReview } from "./analyze";
import type { AnalysisMessage, AnalysisRequest } from "./analysis.worker";

/** Analyzes a finished match in a worker. */
export function analyzeInWorker(
  match: MatchState,
  seat: Seat,
  onProgress: (done: number, total: number) => void,
  options: AnalysisOptions = DEFAULT_ANALYSIS,
): { promise: Promise<GameReview>; cancel: () => void } {
  let cancel = () => {};
  const worker = new Worker(new URL("./analysis.worker.ts", import.meta.url), { type: "module" });
  const promise = new Promise<GameReview>((resolve, reject) => {
    worker.onmessage = ({ data }: MessageEvent<AnalysisMessage>) => {
      if (data.type === "progress") onProgress(data.done, data.total);
      else {
        worker.terminate();
        if (data.type === "done") resolve(data.review);
        else reject(new Error(data.error));
      }
    };
    worker.onerror = (e) => {
      worker.terminate();
      reject(new Error(e.message));
    };
    const request: AnalysisRequest = { match, seat, options };
    worker.postMessage(request);
    cancel = () => {
      worker.terminate();
      reject(new Error("Cancelled"));
    };
  });
  return { promise, cancel: () => cancel() };
}
