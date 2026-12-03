import assert from "node:assert/strict";
import { afterEach, describe, test } from "node:test";

import { type Config, parseConfig } from "./config";

// Inputs with defaults in action.yml. The runner fills these in, so tests must too.
const actionDefaults = {
  skipPush: "false",
  useDaemon: "true",
  skipAddingSubstituter: "false",
};

function inputVar(name: string): string {
  return `INPUT_${name.replace(/ /g, "_").toUpperCase()}`;
}

let setVars: string[] = [];

afterEach(() => {
  for (const name of setVars) {
    delete process.env[name];
  }
  setVars = [];
});

function parseWith(inputs: Record<string, string>): Config {
  for (const [name, value] of Object.entries({
    name: "mycache",
    ...actionDefaults,
    ...inputs,
  })) {
    const key = inputVar(name);
    process.env[key] = value;
    setVars.push(key);
  }
  return parseConfig();
}

describe("host", () => {
  test("unset inherits the host from the CLI", () => {
    assert.deepEqual(parseWith({}).host, { kind: "inherit" });
  });

  test("a URL is used as is", () => {
    assert.deepEqual(parseWith({ host: "https://cachix.example.com" }).host, {
      kind: "url",
      url: "https://cachix.example.com",
    });
  });

  test("trailing slashes are stripped", () => {
    assert.deepEqual(parseWith({ host: "http://localhost:8080//" }).host, {
      kind: "url",
      url: "http://localhost:8080",
    });
  });

  for (const host of ["cachix.example.com", "ftp://cachix.example.com"]) {
    test(`rejects ${host}`, () => {
      assert.throws(
        () => parseWith({ host }),
        /host must be an http or https URL/,
      );
    });
  }
});

describe("cachixSource", () => {
  test("installs from cachix.org by default", () => {
    assert.deepEqual(parseWith({}).cachixSource, {
      kind: "auto",
      installHost: "https://cachix.org",
    });
  });

  test("installs from host when set", () => {
    assert.deepEqual(
      parseWith({ host: "https://cachix.example.com/" }).cachixSource,
      { kind: "auto", installHost: "https://cachix.example.com" },
    );
  });

  test("cachixVersion installs that version from host", () => {
    assert.deepEqual(
      parseWith({ host: "https://cachix.example.com", cachixVersion: "1.9.0" })
        .cachixSource,
      {
        kind: "installVersion",
        version: "1.9.0",
        reason: "set by cachixVersion",
        installHost: "https://cachix.example.com",
      },
    );
  });

  for (const version of ["latest", "1.15.0", "1.7", "0.3.8"]) {
    test(`cachixVersion accepts ${version}`, () => {
      const source = parseWith({ cachixVersion: version }).cachixSource;
      assert.equal(source.kind === "installVersion" && source.version, version);
    });
  }

  for (const version of [
    "Latest",
    "v1.15.0",
    "1",
    "1.15.0.0",
    "01.15.0",
    "1.15.0-rc1",
    "1.15.0; true",
  ]) {
    test(`cachixVersion rejects ${JSON.stringify(version)}`, () => {
      assert.throws(
        () => parseWith({ cachixVersion: version }),
        /cachixVersion must be "latest" or a version such as 1.15.0/,
      );
    });
  }

  test("cachixBin", () => {
    assert.deepEqual(parseWith({ cachixBin: "/bin/cachix" }).cachixSource, {
      kind: "bin",
      path: "/bin/cachix",
    });
  });

  test("installCommand", () => {
    assert.deepEqual(
      parseWith({ installCommand: "nix profile install nixpkgs#cachix" })
        .cachixSource,
      { kind: "installCommand", command: "nix profile install nixpkgs#cachix" },
    );
  });

  test("rejects more than one install input", () => {
    assert.throws(
      () => parseWith({ cachixBin: "/bin/cachix", cachixVersion: "1.9.0" }),
      /Set only one of cachixBin, installCommand and cachixVersion. Got: cachixBin, cachixVersion./,
    );
  });
});

describe("push", () => {
  test("nothing without credentials", () => {
    assert.deepEqual(parseWith({}).push, {
      kind: "none",
      reason: "noCredentials",
    });
  });

  test("skipPush wins over credentials", () => {
    assert.deepEqual(parseWith({ authToken: "token", skipPush: "true" }).push, {
      kind: "none",
      reason: "skipPush",
    });
  });

  test("built paths with the daemon by default", () => {
    assert.deepEqual(parseWith({ authToken: "token" }).push, {
      kind: "built",
      useDaemon: true,
      pushFilter: undefined,
    });
  });

  test("a signing key counts as credentials", () => {
    assert.deepEqual(
      parseWith({
        signingKey: "key",
        useDaemon: "false",
        pushFilter: "-source$",
      }).push,
      { kind: "built", useDaemon: false, pushFilter: "-source$" },
    );
  });

  test("pathsToPush", () => {
    assert.deepEqual(
      parseWith({
        authToken: "token",
        pathsToPush: "/nix/store/a\n /nix/store/b",
      }).push,
      { kind: "paths", paths: ["/nix/store/a", "/nix/store/b"] },
    );
  });

  test("rejects pathsToPush with pushFilter", () => {
    assert.throws(
      () => parseWith({ pathsToPush: "/nix/store/a", pushFilter: "-source$" }),
      /Set only one of pathsToPush and pushFilter./,
    );
  });
});
