import * as path from "node:path";
import { assertNever } from "./util";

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
  cli: CachixCli;
  cachixArgs: string[];
  push: PushState;
}

/** The Cachix CLI and the server it connects to. */
export interface CachixCli {
  bin: string;
  host: ServerHost;
}

/** The Cachix server that the CLI connects to. */
export type ServerHost =
  // Use the host from cachix.dhall, or the CLI's default.
  | { kind: "inherit" }
  // host: connect to this URL.
  | { kind: "url"; url: string };

/** Args for a Cachix command that talks to the server. */
export function serverArgs(cli: CachixCli, args: string[]): string[] {
  switch (cli.host.kind) {
    case "inherit":
      return args;
    case "url":
      return ["--host", cli.host.url, ...args];
    default:
      return assertNever(cli.host);
  }
}

export const POST_STATE_KEY = "postState";

export function pidFilePath(daemonDir: string): string {
  return path.join(daemonDir, "daemon.pid");
}

export function daemonLogPath(daemonDir: string): string {
  return path.join(daemonDir, "daemon.log");
}
