import { describe, expect, test } from "bun:test";
import { evalCases } from "../src/cases";

describe("Linux admin suite", () => {
  const cases = evalCases.filter((testCase) => testCase.suites.includes("linux-admin"));

  test("contains the intended larger 18-case evaluation", () => {
    expect(cases).toHaveLength(18);
    expect(new Set(cases.map((testCase) => testCase.id)).size).toBe(18);
  });

  test("covers manuals, search, summarization, and command selection", () => {
    const categories = new Set(cases.map((testCase) => testCase.category));
    expect(categories.has("manual lookup")).toBe(true);
    expect(categories.has("log search")).toBe(true);
    expect(categories.has("file summarization")).toBe(true);
    expect(categories.has("command selection")).toBe(true);
  });

  test("keeps every task on the restricted read-only Bash tool", () => {
    for (const testCase of cases) {
      expect(testCase.requestedFirstTool).toBe("bash");
      expect(testCase.availableTools).toEqual(["bash"]);
    }
  });
});
