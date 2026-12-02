import * as path from "node:path";

export type NoPushReason = "skipPush" | "noCredentials";

export type PushState =
  | { kind: "none"; reason: NoPushReason }
  | { kind: "paths"; paths: string[] }
  | {
      kind: "storeScan";
      preBuildPathsFile: string;
      pushFilter: string | undefined;
    }
  | { kind: "daemon"; daemonDir: string };

/** Run state passed to the post phase. */
export interface PostState {
  cacheName: string;
  cachixBin: string;
  cachixArgs: string[];
  push: PushState;
}

export const POST_STATE_KEY = "postState";

export function pidFilePath(daemonDir: string): string {
  return path.join(daemonDir, "daemon.pid");
}

export function daemonLogPath(daemonDir: string): string {
  return path.join(daemonDir, "daemon.log");
}
