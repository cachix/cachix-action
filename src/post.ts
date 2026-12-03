import * as core from "@actions/core";
import * as exec from "@actions/exec";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { Tail } from "tail";

import {
  POST_STATE_KEY,
  type PostState,
  daemonLogPath,
  pidFilePath,
  serverArgs,
} from "./state";
import { assertNever } from "./util";

// Default store scan args
const defaultStoreScanCachixArgs = ["-j8"];

async function upload(state: PostState): Promise<void> {
  const { cli, cacheName, cachixArgs, push } = state;

  core.startGroup("Cachix: push");

  switch (push.kind) {
    case "none":
      core.info("Pushing is disabled.");
      switch (push.reason) {
        case "skipPush":
          core.info("skipPush is enabled.");
          break;
        case "noCredentials":
          core.info(
            "Missing a Cachix auth token. Provide an authToken and/or signingKey to enable pushing to the cache.",
          );
          break;
        default:
          assertNever(push.reason);
      }
      break;

    case "paths":
      await exec.exec(
        cli.bin,
        serverArgs(cli, ["push", ...cachixArgs, cacheName, ...push.paths]),
      );
      break;

    case "storeScan":
      await exec.exec(`${__dirname}/push-paths.sh`, [
        cli.bin,
        cli.host.kind === "url" ? cli.host.url : "",
        cacheName,
        push.preBuildPathsFile,
        push.pushFilter ?? "",
        ...(cachixArgs.length > 0 ? cachixArgs : defaultStoreScanCachixArgs),
      ]);
      break;

    case "daemon":
      await stopDaemon(cli.bin, push.daemonDir);
      break;

    default:
      assertNever(push);
  }

  core.endGroup();
}

async function stopDaemon(cachixBin: string, daemonDir: string): Promise<void> {
  const daemonPid = parseInt(
    await fs.readFile(pidFilePath(daemonDir), { encoding: "utf8" }),
  );

  if (!daemonPid) {
    core.error("Failed to find PID of Cachix Daemon. Skipping push.");
    return;
  }

  core.debug(`Found Cachix daemon with pid ${daemonPid}`);

  const daemonLog = new Tail(daemonLogPath(daemonDir), {
    fromBeginning: true,
  });
  daemonLog.on("line", (line) => core.info(line));

  // Give the Nix daemon/socket some time to flush all the post-build hooks.
  await waitFor(500);

  try {
    core.debug("Waiting for Cachix daemon to exit...");
    await exec.exec(cachixBin, [
      "daemon",
      "stop",
      "--socket",
      path.join(daemonDir, "daemon.sock"),
    ]);
  } finally {
    // Wait a bit for the logs to flush through.
    await waitFor(1000);
    daemonLog.unwatch();
    await fs.rm(daemonDir, { recursive: true });
  }
}

function waitFor(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function run(): Promise<void> {
  const savedState = core.getState(POST_STATE_KEY);
  if (savedState === "") {
    core.info("Skipping the push, because the setup did not finish.");
    return;
  }

  await upload(JSON.parse(savedState) as PostState);
}

run().catch((error) => {
  core.setFailed(`Action failed with error: ${error}`);
});
