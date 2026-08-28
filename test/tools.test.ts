import { describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { normalizeMiniCPMBashCommand, resolveWorkspacePath, runBash, validateBashCommand } from "../src/tools";

describe("bash policy", () => {
  test("normalizes only trailing MiniCPM XML parser leakage", () => {
    expect(normalizeMiniCPMBashCommand("grep error logs/app.log</param></function>")).toBe("grep error logs/app.log");
    expect(normalizeMiniCPMBashCommand("wc -l file.txt]</param></function>")).toBe("wc -l file.txt");
    expect(normalizeMiniCPMBashCommand("grep '</param>' file.txt")).toBe("grep '</param>' file.txt");
  });

  test("allows read-only pipelines", () => {
    expect(() => validateBashCommand("awk 'NR > 1 { sum += $2 } END { print sum }' measurements.txt")).not.toThrow();
    expect(() => validateBashCommand("find notes -name '*.txt' -print && cat notes/final-note.txt")).not.toThrow();
    expect(() => validateBashCommand("man grep | grep -A 2 -- '--fixed-strings'")).not.toThrow();
    expect(() => validateBashCommand("whatis journalctl")).not.toThrow();
  });

  test("blocks writes, network commands, and path escapes", () => {
    expect(() => validateBashCommand("rm -rf .")).toThrow("allowlist");
    expect(() => validateBashCommand("curl https://example.com")).toThrow();
    expect(() => validateBashCommand("cat ../secret")).toThrow("blocked");
    expect(() => validateBashCommand("cat /etc/passwd")).toThrow("Absolute");
    expect(() => validateBashCommand("cat file > other")).toThrow("redirection");
    expect(() => validateBashCommand("df -h /")).toThrow("recommendation-only");
  });

  test("suggests a relative Bash command for MiniCPM's virtual workspace prefix", () => {
    expect(() => validateBashCommand("find /workspace/notes -name '*.txt'")).toThrow(
      "find notes -name '*.txt'",
    );
  });

  test("explains awk field expansion before execution", () => {
    expect(() => validateBashCommand('awk "{ total += $2 }" measurements.txt')).toThrow(
      "awk field variables such as $2 inside double quotes",
    );
  });

  test("reports an upstream file error even when the final pipeline command exits zero", async () => {
    const workspace = await mkdtemp(join(tmpdir(), "minicpm-tools-test-"));
    try {
      await expect(runBash(workspace, "cat missing.txt | wc -l")).rejects.toThrow("upstream file error");
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });
});

describe("workspace paths", () => {
  test("resolves relative paths inside the workspace", () => {
    expect(resolveWorkspacePath("/tmp/eval", "config/app.json")).toBe(resolve("/tmp/eval/config/app.json"));
  });

  test("rejects escapes", () => {
    expect(() => resolveWorkspacePath("/tmp/eval", "../secret")).toThrow("escapes");
    expect(() => resolveWorkspacePath("/tmp/eval", "/etc/passwd")).toThrow("relative path");
  });

  test("suggests a concrete relative path for a virtual workspace prefix", () => {
    expect(() => resolveWorkspacePath("/tmp/eval", "/workspace/config/app.json")).toThrow(
      'Retry with the relative path "config/app.json"',
    );
  });
});
