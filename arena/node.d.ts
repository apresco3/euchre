// The little of Node the arena bot uses (the project has no @types/node).
declare module "node:crypto" {
  export function randomUUID(): string;
  export function createHmac(algorithm: "sha256", key: string): { update(data: string): { digest(form: "hex"): string } };
}
declare module "node:os" {
  export function availableParallelism(): number;
}
declare module "node:url" {
  export function fileURLToPath(url: string | URL): string;
}
declare module "node:worker_threads" {
  export const isMainThread: boolean;
  export const parentPort: { on(event: "message", listener: (message: any) => void): void; postMessage(message: unknown): void } | null;
  export class Worker {
    constructor(file: URL, options?: { workerData?: unknown });
    on(event: "message", listener: (message: any) => void): this;
    on(event: "error", listener: (error: Error) => void): this;
    postMessage(message: unknown): void;
    terminate(): Promise<number>;
  }
}
declare const process: {
  readonly env: Record<string, string | undefined>;
  exit(code?: number): never;
  loadEnvFile(path: string): void;
  on(signal: "SIGINT" | "SIGTERM" | "exit", listener: () => void): void;
};
