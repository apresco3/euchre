import { type LabChunk, type LabJob, type LabOptions, type SamplePlayout, prepare, runChunk, samplePlayouts } from "./evaluate";
import type { LabPosition } from "./position";

/** One chunk of a lab run to work out (see evaluate.ts). The position comes with every request: a worker keeps the last one ready. */
export interface LabRequest {
  readonly id: number;
  /** Tells runs apart, so that a worker knows when the position it has ready is still the one asked about. */
  readonly run: number;
  readonly position: LabPosition;
  readonly options: LabOptions;
  readonly chunk: number;
  /** Instead of a chunk: a few playouts of one option to watch (see samplePlayouts). */
  readonly samples?: { readonly option: number; readonly count: number };
}

export type LabMessage =
  | { readonly id: number; readonly ok: true; readonly chunk: LabChunk }
  | { readonly id: number; readonly ok: true; readonly samples: SamplePlayout[] }
  | { readonly id: number; readonly ok: false; readonly error: string };

let ready: { run: number; job: LabJob } | null = null;

/** A worker's answer to one request. Apart from the worker itself (lab.worker.ts), so it can be run without one. */
export function answerLab(request: LabRequest): LabMessage {
  try {
    if (ready?.run !== request.run) ready = { run: request.run, job: prepare(request.position, request.options) };
    if (request.samples) return { id: request.id, ok: true, samples: samplePlayouts(ready.job, request.samples.option, request.samples.count) };
    return { id: request.id, ok: true, chunk: runChunk(ready.job, request.chunk) };
  } catch (error) {
    return { id: request.id, ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}
