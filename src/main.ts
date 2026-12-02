import * as core from "@actions/core";
import * as exec from "@actions/exec";
import { spawn } from "node:child_process";
import * as fs from "node:fs/promises";
import { openSync } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { Tail } from "tail";
import which from "which";
import semver from "semver";

import { getListInput, getOptionalInput } from "./inputs";

function assertNever(value: never): never {
  throw new Error(`Unhandled case: ${JSON.stringify(value)}`);
}

interface Config {
  cacheName: string;
  extraPullCaches: string[];
  authToken: string | undefined;
  signingKey: string | undefined;
  addSubstituter: boolean;
  cachixArgs: string[];
  cachixSource: CachixSource;
  push: PushIntent;
}

/** Where the Cachix CLI comes from. */
type CachixSource =
  // cachixBin: use this binary.
  | { kind: "bin"; path: string }
  // installCommand: install with this command.
  | { kind: "installCommand"; command: string }
  // cachixVersion: install this version.
  | { kind: "installVersion"; version: string; reason: string }
  // Default: install default version or use binary from PATH
  | { kind: "auto" };

type NoPushReason = "skipPush" | "noCredentials";

/** What the user asked to push. */
type PushIntent =
  | { kind: "none"; reason: NoPushReason }
  // pathsToPush: push exactly these paths.
  | { kind: "paths"; paths: string[] }
  // Push every path built during the job.
  | { kind: "built"; useDaemon: boolean; pushFilter: string | undefined };

/** Reads and validates the action inputs. Throws if an input is invalid, or if inputs conflict. */
function parseConfig(): Config {
  const authToken = getOptionalInput("authToken");
  const signingKey = getOptionalInput("signingKey");

  return {
    cacheName: core.getInput("name", { required: true }),
    extraPullCaches: getListInput("extraPullNames", "comma"),
    authToken,
    signingKey,
    addSubstituter: !core.getBooleanInput("skipAddingSubstituter"),
    cachixArgs: getListInput("cachixArgs", "whitespace"),
    cachixSource: parseCachixSource(),
    push: parsePushIntent({
      hasCredentials: authToken !== undefined || signingKey !== undefined,
    }),
  };
}

function parseCachixSource(): CachixSource {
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
    return {
      kind: "installVersion",
      version: cachixVersion,
      reason: "set by cachixVersion",
    };
  }
  return { kind: "auto" };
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

/** How we push, once we know what this machine supports. */
type PushPlan =
  | { kind: "none"; reason: NoPushReason }
  // Push a list of paths and their closures.
  | { kind: "paths"; paths: string[] }
  // Scan the store before and after the build, and push the difference.
  // Works anywhere, but only pushes at the end of the job, and is not safe on
  // multi-user machines, because it may push paths built by other users.
  | { kind: "storeScan"; pushFilter: string | undefined }
  // Push each path as it is built, through a Nix post-build hook and the Cachix Daemon.
  // Needs Cachix 1.7.0 or newer, and a user that is allowed to set post-build-hook.
  | { kind: "daemon"; pushFilter: string | undefined };

type PushState =
  | { kind: "none"; reason: NoPushReason }
  | { kind: "paths"; paths: string[] }
  | {
      kind: "storeScan";
      preBuildPathsFile: string;
      pushFilter: string | undefined;
    }
  | { kind: "daemon"; daemonDir: string };

/** Run state passed to the post phase. */
interface PostState {
  cacheName: string;
  cachixBin: string;
  cachixArgs: string[];
  push: PushState;
}

// Default store scan args
const defaultStoreScanCachixArgs = ["-j8"];

const POST_STATE_KEY = "postState";
const IS_POST_KEY = "isPost";

async function setup(config: Config): Promise<PostState> {
  const cachixBin = await resolveCachixBin(config.cachixSource);

  // Running --version also checks that the binary exists and is executable.
  const cachixVersion = await core.group("Cachix: checking version", () =>
    readCachixVersion(cachixBin),
  );
  core.info(`Using Cachix ${cachixVersion ?? "(unknown version)"}.`);

  // For managed signing keys and private caches.
  if (config.authToken !== undefined) {
    await exec.exec(cachixBin, ["authtoken", config.authToken]);
  }

  if (config.signingKey !== undefined) {
    core.exportVariable("CACHIX_SIGNING_KEY", config.signingKey);
  }

  if (config.addSubstituter) {
    await core.group(`Cachix: using cache ${config.cacheName}`, () =>
      exec.exec(cachixBin, ["use", config.cacheName]),
    );
  } else {
    core.info(
      "Not adding the Cachix cache to substituters, because skipAddingSubstituter is set.",
    );
  }

  if (config.extraPullCaches.length > 0) {
    await core.group(
      `Cachix: using extra caches ${config.extraPullCaches.join(", ")}`,
      async () => {
        for (const cache of config.extraPullCaches) {
          await exec.exec(cachixBin, ["use", cache]);
        }
      },
    );
  }

  const plan = await planPush(config.push, cachixVersion);
  const push = await startPush(plan, cachixBin, config);

  return {
    cachixBin,
    cacheName: config.cacheName,
    cachixArgs: config.cachixArgs,
    push,
  };
}

async function resolveCachixBin(source: CachixSource): Promise<string> {
  switch (source.kind) {
    case "bin":
      core.info(`Using the Cachix CLI at ${source.path}, set by cachixBin.`);
      return source.path;

    case "installCommand":
      core.info("Installing the Cachix CLI with installCommand.");
      return installCachix(source.command);

    case "installVersion":
      core.info(`Installing Cachix ${source.version}, ${source.reason}.`);
      return installCachix(nixEnvInstallCommand(source.version));

    case "auto": {
      const cachixOnPath = which.sync("cachix", { nothrow: true });
      if (cachixOnPath !== null) {
        core.info(
          `Using the Cachix CLI found on PATH at ${cachixOnPath}. Skipping the installation.`,
        );
        return cachixOnPath;
      }
      const { version, reason } = await defaultCachixVersionForPlatform();
      return resolveCachixBin({ kind: "installVersion", version, reason });
    }

    default:
      return assertNever(source);
  }
}

async function installCachix(installCommand: string): Promise<string> {
  const cachixBin = await core.group("Cachix: installing", async () => {
    await exec.exec("bash", ["-c", installCommand]);
    return which.sync("cachix");
  });
  core.info(`Installed the Cachix CLI at ${cachixBin}.`);
  return cachixBin;
}

function nixEnvInstallCommand(version: string): string {
  return `nix-env --quiet -j8 -iA cachix -f https://cachix.org/api/v1/install/${version}`;
}

const lastIntelMacCachixVersion = "1.11.1";

async function defaultCachixVersionForPlatform(): Promise<{
  version: string;
  reason: string;
}> {
  const isIntelMac = process.platform === "darwin" && process.arch === "x64";
  if (isIntelMac) {
    return {
      version: lastIntelMacCachixVersion,
      reason:
        "the last release with a prebuilt binary for Intel macOS. Set cachixVersion to choose a different version",
    };
  }

  // Read at runtime, so that a version bump does not need a rebuild of dist.
  const versionFile = path.join(__dirname, "..", "cachix-version.json");
  const { version } = JSON.parse(await fs.readFile(versionFile, "utf8")) as {
    version: string;
  };
  return { version, reason: "the default version pinned by this release" };
}

async function readCachixVersion(
  cachixBin: string,
): Promise<semver.SemVer | null> {
  const output = await execToVariable(cachixBin, ["--version"]);
  return semver.coerce(output.split(" ")[1]);
}

async function planPush(
  intent: PushIntent,
  cachixVersion: semver.SemVer | null,
): Promise<PushPlan> {
  switch (intent.kind) {
    case "none":
      return { kind: "none", reason: intent.reason };

    case "paths":
      return { kind: "paths", paths: intent.paths };

    case "built": {
      const { useDaemon, pushFilter } = intent;
      if (!useDaemon) {
        return { kind: "storeScan", pushFilter };
      }

      const supportsDaemon =
        cachixVersion !== null && semver.gte(cachixVersion, "1.7.0");
      if (!supportsDaemon) {
        core.warning(
          `Cachix Daemon is not supported by this version of Cachix (${cachixVersion}). Ignoring the 'useDaemon' option.`,
        );
        return { kind: "storeScan", pushFilter };
      }

      if (!(await isTrustedUser())) {
        core.warning(
          "This user is not allowed to set the post-build-hook. Ignoring the 'useDaemon' option.",
        );
        return { kind: "storeScan", pushFilter };
      }

      return { kind: "daemon", pushFilter };
    }

    default:
      return assertNever(intent);
  }
}

async function startPush(
  plan: PushPlan,
  cachixBin: string,
  config: Config,
): Promise<PushState> {
  const tmpdir = process.env["RUNNER_TEMP"] ?? os.tmpdir();

  switch (plan.kind) {
    case "none":
      return { kind: "none", reason: plan.reason };

    case "paths":
      return { kind: "paths", paths: plan.paths };

    case "storeScan": {
      // Remember the existing store paths.
      const preBuildPathsFile = path.join(tmpdir, "store-path-pre-build");
      await exec.exec("sh", [
        "-c",
        `${__dirname}/list-nix-store.sh > ${preBuildPathsFile}`,
      ]);
      return {
        kind: "storeScan",
        preBuildPathsFile,
        pushFilter: plan.pushFilter,
      };
    }

    case "daemon": {
      const daemonDir = await startDaemon({
        cachixBin,
        cacheName: config.cacheName,
        cachixArgs: config.cachixArgs,
        tmpdir,
      });
      await registerPostBuildHook(cachixBin, daemonDir, plan.pushFilter);
      return { kind: "daemon", daemonDir };
    }

    default:
      return assertNever(plan);
  }
}

async function startDaemon(options: {
  cachixBin: string;
  cacheName: string;
  cachixArgs: string[];
  tmpdir: string;
}): Promise<string> {
  const { cachixBin, cacheName, cachixArgs, tmpdir } = options;
  const daemonDirPrefix = "cachix";
  const socketName = "daemon.sock";
  let daemonDir = await fs.mkdtemp(path.join(tmpdir, daemonDirPrefix));
  let socketPath = path.join(daemonDir, socketName);

  // Unix socket paths are limited to:
  //   108 characters on Linux
  //   104 characters on BSD/macOS
  // If the path is too long, recreate in os.tmpdir() instead.
  const maxSocketPathLen = os.platform() === "linux" ? 108 : 104;
  if (socketPath.length > maxSocketPathLen) {
    const oldSocketPath = socketPath;
    await fs.rm(daemonDir, { recursive: true });
    daemonDir = await fs.mkdtemp(path.join(os.tmpdir(), daemonDirPrefix));
    socketPath = path.join(daemonDir, socketName);
    core.warning(
      `Socket path too long (${oldSocketPath.length} > ${maxSocketPathLen} chars), using shorter path: ${oldSocketPath} -> ${socketPath}`,
    );
  }

  const daemonLog = openSync(daemonLogPath(daemonDir), "a");

  const daemon = spawn(
    cachixBin,
    ["daemon", "run", "--socket", socketPath, cacheName, ...cachixArgs],
    {
      stdio: ["ignore", daemonLog, daemonLog],
      detached: true,
    },
  );

  daemon.on("error", (error) => {
    core.error(`Cachix Daemon failed: ${error}`);
  });

  if (daemon.pid === undefined) {
    throw new Error("Failed to spawn the Cachix Daemon.");
  }

  core.debug(`Spawned Cachix Daemon with PID: ${daemon.pid}`);
  await fs.writeFile(pidFilePath(daemonDir), daemon.pid.toString());

  // Detach the daemon process from the current process.
  daemon.unref();

  return daemonDir;
}

async function upload(state: PostState): Promise<void> {
  const { cachixBin, cacheName, cachixArgs, push } = state;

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
      await exec.exec(cachixBin, [
        "push",
        ...cachixArgs,
        cacheName,
        ...push.paths,
      ]);
      break;

    case "storeScan":
      await exec.exec(`${__dirname}/push-paths.sh`, [
        cachixBin,
        cacheName,
        push.preBuildPathsFile,
        push.pushFilter ?? "",
        ...(cachixArgs.length > 0 ? cachixArgs : defaultStoreScanCachixArgs),
      ]);
      break;

    case "daemon":
      await stopDaemon(cachixBin, push.daemonDir);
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

function pidFilePath(daemonDir: string): string {
  return path.join(daemonDir, "daemon.pid");
}

function daemonLogPath(daemonDir: string): string {
  return path.join(daemonDir, "daemon.log");
}

// Exec a command and return the stdout as a string.
async function execToVariable(
  command: string,
  args?: string[],
  options?: exec.ExecOptions,
): Promise<string> {
  let output = "";
  const listeners = {
    stdout: (data: Buffer) => {
      output += data.toString();
    },
  };
  await exec.exec(command, args, { ...options, listeners });
  return output;
}

// Register the post-build-hook.
//
// From the nix.conf manual:
//
// If NIX_USER_CONF_FILES is set, then each path separated by : will be loaded in reverse order.
//
// Otherwise it will look for nix/nix.conf files in XDG_CONFIG_DIRS and XDG_CONFIG_HOME. If
// unset, XDG_CONFIG_DIRS defaults to /etc/xdg, and XDG_CONFIG_HOME defaults to $HOME/.config
// as per XDG Base Directory Specification.
//
// The system nix.conf ($NIX_CONF_DIR/nix.conf) is always loaded first.
//
// If the user has overridden the default nix.conf locations with NIX_USER_CONF_FILES, we reuse it and prepend our own config.
// If the user has set NIX_CONF, we append our config to it.
async function registerPostBuildHook(
  cachixBin: string,
  daemonDir: string,
  pushFilter: string | undefined,
): Promise<void> {
  const postBuildHookScriptPath = path.join(daemonDir, "post-build-hook.sh");
  await fs.writeFile(
    postBuildHookScriptPath,
    `
    #!/usr/bin/env bash

    set -eu
    set -f # disable globbing

    PUSH_FILTER="${pushFilter ?? ""}"

    filterPaths() {
      local regex=$1
      local paths=$2

      for path in $paths; do
        echo $path | grep -vEe $regex
      done | xargs
    }

    if [ -n "$PUSH_FILTER" ]; then
      OUT_PATHS=$(filterPaths $PUSH_FILTER "$OUT_PATHS")
    fi

    ${cachixBin} daemon push \
      --socket ${daemonDir}/daemon.sock \
      $OUT_PATHS || echo "cachix: daemon push failed with exit $?; continuing." >&2
    exit 0
    `,
    // Make the post-build-hook executable.
    { mode: 0o755 },
  );
  core.debug(`Wrote post-build-hook script to ${postBuildHookScriptPath}`);

  const postBuildHookConfigPath = path.join(daemonDir, "nix.conf");
  await fs.writeFile(
    postBuildHookConfigPath,
    `post-build-hook = ${postBuildHookScriptPath}`,
  );
  core.debug(`Wrote post-build-hook nix config to ${postBuildHookConfigPath}`);

  const existingNixConf = process.env["NIX_CONF"];
  if (existingNixConf) {
    core.exportVariable(
      "NIX_CONF",
      `${existingNixConf}\npost-build-hook = ${postBuildHookScriptPath}`,
    );
    core.debug("Registered post-build-hook in NIX_CONF");
    return;
  }

  const existingUserConfFiles = process.env["NIX_USER_CONF_FILES"] ?? "";
  const userConfFiles = existingUserConfFiles
    ? [postBuildHookConfigPath, existingUserConfFiles]
    : [postBuildHookConfigPath, ...getUserConfigFiles()];

  core.exportVariable(
    "NIX_USER_CONF_FILES",
    userConfFiles.filter((file) => file !== "").join(":"),
  );
  core.debug(
    `Registered post-build-hook in NIX_USER_CONF_FILES=${process.env["NIX_USER_CONF_FILES"]}`,
  );
}

function getUserConfigFiles(): string[] {
  return getUserConfigDirs().map((dir) => path.join(dir, "nix", "nix.conf"));
}

function getUserConfigDirs(): string[] {
  const xdgConfigHome =
    process.env["XDG_CONFIG_HOME"] ?? path.join(os.homedir(), ".config");
  const xdgConfigDirs = (process.env["XDG_CONFIG_DIRS"] ?? "/etc/xdg").split(
    ":",
  );
  return [xdgConfigHome, ...xdgConfigDirs];
}

async function isTrustedUser(): Promise<boolean> {
  try {
    const user = os.userInfo().username;
    core.debug(`Checking if user ${user} is trusted`);

    const userGroups = await execToVariable("id", ["-Gn", user], {
      silent: true,
    }).then((str) => str.trim().split(" "));
    core.debug(`User ${user} is in groups ${userGroups}`);

    const [trustedUsers, trustedGroups] = await fetchTrustedUsers().then(
      partitionUsersAndGroups,
    );
    core.debug(`Trusted users: ${trustedUsers}`);
    core.debug(`Trusted groups: ${trustedGroups}`);

    // Check if Nix is installed in single-user mode.
    const isStoreWritable = await isWritable("/nix/store");
    core.debug(`Is store writable: ${isStoreWritable}`);

    const isTrusted =
      isStoreWritable ||
      trustedUsers.includes(user) ||
      trustedGroups.some((group) => userGroups.includes(group));

    core.debug(`User ${user} is trusted: ${isTrusted}`);

    return isTrusted;
  } catch (error) {
    core.warning(
      "Failed to determine if the user is trusted. Assuming untrusted user.",
    );
    core.debug(`error: ${error}`);
    return false;
  }
}

async function isWritable(path: string): Promise<boolean> {
  try {
    await fs.access(path, fs.constants.W_OK);
    return true;
  } catch {
    return false;
  }
}

async function fetchTrustedUsers(): Promise<string[]> {
  try {
    const conf = await execToVariable("nix", ["show-config"], {
      silent: true,
    });
    const match = conf.match(/trusted-users = (.+)/m);
    return match?.length === 2 ? match[1].split(" ") : [];
  } catch {
    core.warning("Failed to read the Nix configuration");
    return [];
  }
}

function partitionUsersAndGroups(mixedUsers: string[]): [string[], string[]] {
  const users: string[] = [];
  const groups: string[] = [];

  for (const item of mixedUsers) {
    if (item.startsWith("@")) {
      groups.push(item.slice(1));
    } else {
      users.push(item);
    }
  }

  return [users, groups];
}

function waitFor(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function run(): Promise<void> {
  const isPost = core.getState(IS_POST_KEY) === "true";

  try {
    if (isPost) {
      await runPost();
    } else {
      core.saveState(IS_POST_KEY, "true");
      await runMain();
    }
  } catch (error) {
    core.setFailed(`Action failed with error: ${error}`);
  }
}

async function runMain(): Promise<void> {
  const config = parseConfig();
  const postState = await setup(config);
  core.saveState(POST_STATE_KEY, JSON.stringify(postState));
  core.debug("Setup done");
}

async function runPost(): Promise<void> {
  const savedState = core.getState(POST_STATE_KEY);
  if (savedState === "") {
    core.info("Skipping the push, because the setup did not finish.");
    return;
  }

  await upload(JSON.parse(savedState) as PostState);
}
