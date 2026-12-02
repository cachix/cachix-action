import * as core from "@actions/core";

/** An input, or undefined if it is not set. */
export function getOptionalInput(name: string): string | undefined {
  const value = core.getInput(name);
  return value === "" ? undefined : value;
}

/** An input split into a list. Empty entries are dropped. */
export function getListInput(
  name: string,
  separator: "whitespace" | "comma",
): string[] {
  const pattern = separator === "comma" ? "," : /\s+/;
  return core
    .getInput(name)
    .split(pattern)
    .map((item) => item.trim())
    .filter((item) => item !== "");
}
