import { describe, expect, it } from "vitest";
import { readResponseCodeFromFragment } from "./response-code";

describe("readResponseCodeFromFragment", () => {
  it.each([
    ["#response_code=abc", "abc"],
    ["response_code=abc", "abc"],
    ["#state=xyz&response_code=a%2Bb", "a+b"],
  ])("reads the code from %s", (fragment, expected) => {
    expect(readResponseCodeFromFragment(fragment)).toBe(expected);
  });

  it.each([
    "",
    "#",
    "#state=xyz",
    "#response_code=",
  ])("returns null when %s carries no code", (fragment) => {
    expect(readResponseCodeFromFragment(fragment)).toBeNull();
  });
});
