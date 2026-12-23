import type { Action } from "../src/engine/hand";
import { type Decision, ProtocolError, type ArenaRules, readBinary, readCompact, readJson, readRules, writeBinary, writeCompact, writeJson } from "./protocol";
import type { Recorder } from "./record";

export interface BotCard {
  readonly name: string;
  readonly version: string;
  readonly author: string;
}
type Bag = Record<string, any>;
type Decide = (decisions: readonly Decision[], timeoutMs: number) => Promise<Action[]>;

/** Runs remembered, for what their announcement said of the rules. */
const RUNS = 50;

/** Answers what the arena sends down the line, one frame at a time. */
export class Session {
  private readonly runs = new Map<string, ArenaRules>();
  /** Counted for the log. */
  readonly count = { decisions: 0, batches: 0, errors: 0, slowest: 0 };
  constructor(
    private readonly bot: BotCard,
    private readonly decide: Decide,
    private readonly record?: Recorder,
  ) {}

  health(): Bag {
    return {
      status: "ok",
      protocolVersion: "1.0",
      bot: { ...this.bot, language: "TypeScript" },
      capabilities: { batch: true, maxBatchSize: 128, encodings: ["binary", "compact-json", "json"], compression: ["none"], omitLegalActions: true },
    };
  }

  /** A text frame's answer. */
  async text(frame: string): Promise<string> {
    let corrId: unknown = null;
    try {
      const m = JSON.parse(frame) as Bag;
      corrId = m.corrId;
      return JSON.stringify({ corrId, statusCode: 200, ok: true, payload: await this.answer(m) });
    } catch (error) {
      this.count.errors++;
      const [statusCode, message] = error instanceof Declined ? [403, error.message] : error instanceof ProtocolError || error instanceof SyntaxError || error instanceof TypeError ? [400, error.message] : [500, "Internal error"];
      return JSON.stringify({ corrId, statusCode, ok: false, error: message, payload: { error: message } });
    }
  }

  /** A binary frame's answer: a number to match it by, a status, and the moves. */
  async binary(frame: Uint8Array): Promise<Uint8Array> {
    const head = new DataView(frame.buffer, frame.byteOffset, frame.byteLength);
    const reply = (status: number, body: Uint8Array) => {
      const out = new Uint8Array(6 + body.length);
      const view = new DataView(out.buffer);
      view.setUint32(0, frame.length >= 4 ? head.getUint32(0) : 0);
      view.setUint16(4, status);
      out.set(body, 6);
      return out;
    };
    try {
      if (frame.length < 6) throw new ProtocolError("Bad length");
      const decisions = readBinary(frame.subarray(6));
      const moves = await this.timed(decisions, head.getUint16(4) || 1000);
      return reply(200, writeBinary(decisions.map((d, i) => ({ id: d.id as number, action: moves[i]! }))));
    } catch (error) {
      this.count.errors++;
      const bad = error instanceof ProtocolError;
      return reply(bad ? 400 : 500, new TextEncoder().encode(bad ? error.message : "Internal error"));
    }
  }

  private async timed(decisions: readonly Decision[], timeoutMs: number): Promise<Action[]> {
    const start = Date.now();
    const moves = await this.decide(decisions, timeoutMs);
    this.count.decisions += decisions.length;
    this.count.batches++;
    this.count.slowest = Math.max(this.count.slowest, (Date.now() - start) / timeoutMs);
    this.record?.moves(decisions, moves);
    return moves;
  }

  private async answer(m: Bag): Promise<Bag> {
    const p = (m.payload ?? {}) as Bag;
    const timeout = Number(m.timeoutMs) || 1000;
    if (m.op === "tournament_start" || m.op === "game_end") this.record?.said(m.op, p);
    switch (m.op) {
      case "health":
        return this.health();
      case "tournament_start": {
        const rules = readRules(p.rules ?? {});
        if (p.rules?.canadianLoner || p.rules?.defendAlone) throw new Declined("This bot plays neither Canadian loners nor lone defenders");
        this.runs.set(String(p.runId), rules);
        if (this.runs.size > RUNS) this.runs.delete(this.runs.keys().next().value!);
        return { accepted: true };
      }
      case "decide": {
        const d = readJson(p);
        const [move] = await this.timed([d], timeout);
        return { requestId: d.id, action: writeJson(move!) };
      }
      case "decide_batch": {
        if (m.encoding === "compact-json" || Array.isArray(p.d)) {
          const decisions = readCompact(p, this.runs.get(String(m.runId))?.fixedHands ?? 0);
          const moves = await this.timed(decisions, timeout);
          return { bid: p.bid, res: decisions.map((d, i) => [d.id, writeCompact(moves[i]!)]) };
        }
        const rules = readRules(p.rules ?? {});
        const decisions = (p.decisions as Bag[]).map((d) => readJson(d, rules));
        const moves = await this.timed(decisions, timeout);
        return { batchId: p.batchId, responses: decisions.map((d, i) => ({ requestId: d.id, action: writeJson(moves[i]!) })) };
      }
      case "game_end":
        return { ok: true };
      default:
        throw new ProtocolError(`Unknown operation`);
    }
  }
}

class Declined extends Error {}
