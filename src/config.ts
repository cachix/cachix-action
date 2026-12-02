import * as core from "@actions/core";

import { getListInput, getOptionalInput } from "./inputs";
import type { NoPushReason, ServerHost } from "./state";

export const defaultHost = "https://cachix.org";

export interface Config {
  cacheName: string;
  extraPullCaches: string[];
  host: ServerHost;
  authToken: string | undefined;
  signingKey: string | undefined;
  addSubstituter: boolean;
  cachixArgs: string[];
  cachixSource: CachixSource;
  push: PushIntent;
}

/** Where the Cachix CLI comes from. */
export type CachixSource =
  // cachixBin: use this binary.
  | { kind: "bin"; path: string }
  // installCommand: install with this command.
  | { kind: "installCommand"; command: string }
  // cachixVersion: install this version from installHost.
  | {
      kind: "installVersion";
      version: string;
      reason: string;
      installHost: string;
    }
  // Default: install default version from installHost or use binary from PATH
  | { kind: "auto"; installHost: string };

/** What the user asked to push. */
export type PushIntent =
  | { kind: "none"; reason: NoPushReason }
  // pathsToPush: push exactly these paths.
  | { kind: "paths"; paths: string[] }
  // Push every path built during the job.
  | { kind: "built"; useDaemon: boolean; pushFilter: string | undefined };

/** Reads and validates the action inputs. Throws if an input is invalid, or if inputs conflict. */
export function parseConfig(): Config {
  const authToken = getOptionalInput("authToken");
  const signingKey = getOptionalInput("signingKey");
  const host = parseHost();

  return {
    cacheName: core.getInput("name", { required: true }),
    extraPullCaches: getListInput("extraPullNames", "comma"),
    host,
    authToken,
    signingKey,
    addSubstituter: !core.getBooleanInput("skipAddingSubstituter"),
    cachixArgs: getListInput("cachixArgs", "whitespace"),
    cachixSource: parseCachixSource(
      host.kind === "url" ? host.url : defaultHost,
    ),
    push: parsePushIntent({
      hasCredentials: authToken !== undefined || signingKey !== undefined,
    }),
  };
}

function parseHost(): ServerHost {
  const host = getOptionalInput("host");
  if (host === undefined) {
    return { kind: "inherit" };
  }

  let url: URL | undefined;
  try {
    url = new URL(host);
  } catch {
    url = undefined;
  }
  if (url?.protocol !== "https:" && url?.protocol !== "http:") {
    throw new Error(
      `host must be an http or https URL, for example https://cachix.org. Got: ${host}.`,
    );
  }
  // Strip trailing slashes, so that we can append paths to the host.
  return { kind: "url", url: host.replace(/\/+$/, "") };
}

// Semver without pre-release or build tags. The patch is optional, because Cachix has releases like 1.7.
const releasePattern = /^(0|[1-9]\d*)\.(0|[1-9]\d*)(\.(0|[1-9]\d*))?$/;

function parseCachixSource(installHost: string): CachixSource {
  const cachixBin = getOptionalInput("cachixBin");
  const installCommand = getOptionalInput("installCommand");
  const cachixVersion = getOptionalInput("cachixVersion");

  const set = Object.entries({ cachixBin, installCommand, cachixVersion })
    .filter(([, value]) => value !== undefined)
    .map(([input]) => input);
  if (set.length > 1) {
    throw new Error(
      `Set only one of cachixBin, installCommand and cachixVersion. Got: ${set.join(", ")}.`,
    );
  }

  if (cachixBin !== undefined) {
    return { kind: "bin", path: cachixBin };
  }
  if (installCommand !== undefined) {
    return { kind: "installCommand", command: installCommand };
  }
  if (cachixVersion !== undefined) {
    if (cachixVersion !== "latest" && !releasePattern.test(cachixVersion)) {
      throw new Error(
        `cachixVersion must be "latest" or a version such as 1.15.0. Got: ${cachixVersion}.`,
      );
    }
    return {
      kind: "installVersion",
      version: cachixVersion,
      reason: "set by cachixVersion",
      installHost,
    };
  }
  return { kind: "auto", installHost };
}

function parsePushIntent(options: { hasCredentials: boolean }): PushIntent {
  const skipPush = core.getBooleanInput("skipPush");
  const useDaemon = core.getBooleanInput("useDaemon");
  const pathsToPush = getListInput("pathsToPush", "whitespace");
  const pushFilter = getOptionalInput("pushFilter");

  if (pathsToPush.length > 0 && pushFilter !== undefined) {
    throw new Error("Set only one of pathsToPush and pushFilter.");
  }

  if (skipPush) {
    return { kind: "none", reason: "skipPush" };
  }
  if (!options.hasCredentials) {
    return { kind: "none", reason: "noCredentials" };
  }
  if (pathsToPush.length > 0) {
    return { kind: "paths", paths: pathsToPush };
  }
  return { kind: "built", useDaemon, pushFilter };
}
