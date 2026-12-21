import { type LabMessage, type LabRequest, answerLab } from "./respond";

/** Works out chunks of lab runs off the main thread (see respond.ts and client.ts). The page runs several side by side. */
const scope = self as unknown as { onmessage: ((event: MessageEvent<LabRequest>) => void) | null; postMessage(message: LabMessage): void };

scope.onmessage = ({ data }) => scope.postMessage(answerLab(data));
