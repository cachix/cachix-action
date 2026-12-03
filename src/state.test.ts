import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { serverArgs } from "./state";

describe("serverArgs", () => {
  test("inherit passes no --host, so cachix.dhall applies", () => {
    const args = serverArgs({ bin: "cachix", host: { kind: "inherit" } }, [
      "use",
      "mycache",
    ]);
    assert.ok(!args.includes("--host"));
  });

  test("url passes --host with the URL", () => {
    const args = serverArgs(
      {
        bin: "cachix",
        host: { kind: "url", url: "https://cachix.example.com" },
      },
      ["use", "mycache"],
    );
    const flag = args.indexOf("--host");
    assert.notEqual(flag, -1);
    assert.equal(args[flag + 1], "https://cachix.example.com");
  });
});
