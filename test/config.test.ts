import { describe, expect, test } from "bun:test";
import { loadRunConfig, parseCliArgs } from "../src/config";

describe("parseCliArgs", () => {
  test("defaults to the smoke suite", () => {
    expect(parseCliArgs([])).toEqual({ suite: "smoke", caseIds: [], repeat: 1, list: false });
  });

  test("accepts selected cases and output", () => {
    expect(parseCliArgs(["--suite", "full", "--case", "bash-sum", "--repeat", "3", "--output", "report.json"])).toEqual({
      suite: "full",
      caseIds: ["bash-sum"],
      repeat: 3,
      list: false,
      output: "report.json",
    });
  });

  test("accepts the Linux admin suite", () => {
    expect(parseCliArgs(["--suite", "linux-admin"]).suite).toBe("linux-admin");
  });

  test("rejects unknown arguments", () => {
    expect(() => parseCliArgs(["--wat"])).toThrow("Unknown argument");
  });
});

describe("loadRunConfig", () => {
  test("uses conservative defaults", () => {
    const config = loadRunConfig({});
    expect(config.contextWindow).toBe(4096);
    expect(config.maxTokens).toBe(2048);
    expect(config.reasoningBudgetTokens).toBe(0);
    expect(config.reasoningBudgetAfterToolTokens).toBe(0);
    expect(config.reasoningBudgetScope).toBe("all");
    expect(config.agentAttempts).toBe(3);
    expect(config.maxTurns).toBe(8);
    expect(config.temperature).toBe(0.9);
    expect(config.topP).toBe(0.95);
    expect(config.repeatPenalty).toBe(1);
    expect(config.thinking).toBe(true);
    expect(config.seed).toBe(42);
    expect(config.promptVariant).toBe("protocol");
    expect(config.initialToolChoice).toBe("auto");
  });

  test("rejects invalid numeric limits", () => {
    expect(() => loadRunConfig({ MINICPM_MAX_TOKENS: "0" })).toThrow("positive integer");
    expect(() => loadRunConfig({ MINICPM_REASONING_BUDGET: "-1" })).toThrow("nonnegative integer");
  });

  test("accepts required initial tool choice", () => {
    expect(loadRunConfig({ MINICPM_INITIAL_TOOL_CHOICE: "required" }).initialToolChoice).toBe("required");
    expect(loadRunConfig({ MINICPM_INITIAL_TOOL_CHOICE: "requested" }).initialToolChoice).toBe("requested");
  });

  test("accepts the concise prompt variant", () => {
    expect(loadRunConfig({ MINICPM_PROMPT_VARIANT: "concise" }).promptVariant).toBe("concise");
    expect(loadRunConfig({ MINICPM_PROMPT_VARIANT: "linux-admin" }).promptVariant).toBe("linux-admin");
    expect(loadRunConfig({ MINICPM_PROMPT_VARIANT: "linux-admin-examples" }).promptVariant).toBe("linux-admin-examples");
  });

  test("accepts an initial-turn-only reasoning budget", () => {
    expect(loadRunConfig({ MINICPM_REASONING_BUDGET_SCOPE: "initial" }).reasoningBudgetScope).toBe("initial");
    expect(() => loadRunConfig({ MINICPM_REASONING_BUDGET_SCOPE: "later" })).toThrow("initial or all");
  });

  test("supports a larger post-tool reasoning budget", () => {
    const config = loadRunConfig({ MINICPM_REASONING_BUDGET: "64", MINICPM_REASONING_BUDGET_AFTER_TOOL: "128" });
    expect(config.reasoningBudgetTokens).toBe(64);
    expect(config.reasoningBudgetAfterToolTokens).toBe(128);
  });
});
