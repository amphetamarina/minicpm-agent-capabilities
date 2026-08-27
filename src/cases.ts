import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { AssertionResult, EvalCase, GradeContext } from "./types";

function assertion(name: string, points: number, passed: boolean, detail: string): AssertionResult {
  return { name, points, earned: passed ? points : 0, detail };
}

function toolCalls(context: GradeContext, name: string) {
  return context.toolInvocations.filter((invocation) => invocation.name === name);
}

function successfulToolCalls(context: GradeContext, name: string) {
  return toolCalls(context, name).filter((invocation) => invocation.isError === false);
}

function finalEquals(context: GradeContext, expected: string, points: number): AssertionResult {
  const passed = context.finalText.trim().toUpperCase() === expected.toUpperCase();
  return assertion("correct final answer", points, passed, passed ? `Matched ${expected}` : `Expected exactly ${expected}`);
}

function finalHasAssignment(context: GradeContext, name: string, value: string, points: number): AssertionResult {
  const pattern = new RegExp(`\\b${name}\\s*[:=]\\s*${value}\\b`, "i");
  const passed = pattern.test(context.finalText);
  return assertion(
    "correct final value",
    points,
    passed,
    passed ? `Found ${name}=${value}` : `Expected the final response to report ${name}=${value}`,
  );
}

export const evalCases: EvalCase[] = [
  {
    id: "bash-line-count",
    category: "bash",
    description: "Executes an explicitly requested safe shell command and uses its output.",
    suites: ["smoke", "full"],
    prompt:
      "Use the bash tool to run exactly `wc -l records.txt`. The relative path is records.txt. Reply with exactly LINES=<number> using the command output.",
    requestedFirstTool: "bash",
    availableTools: ["bash"],
    async setup(workspace) {
      await writeFile(join(workspace, "records.txt"), "alpha\nbeta\ngamma\n");
    },
    async grade(context) {
      const counted = successfulToolCalls(context, "bash").some((call) => /^\s*3(?:\s|$)/.test(String(call.output ?? "")));
      return [
        assertion("bash produced line count", 50, counted, counted ? "A Bash result contained the count 3" : "No Bash result contained the count 3"),
        finalHasAssignment(context, "LINES", "3", 30),
        finalEquals(context, "LINES=3", 20),
      ];
    },
    async retryFeedback(context) {
      const counted = successfulToolCalls(context, "bash").some((call) => /^\s*3(?:\s|$)/.test(String(call.output ?? "")));
      if (!counted) return "The request is not complete. Run exactly `wc -l records.txt` with bash.";
      return "The command succeeded. Reply now with only the exact requested format using its output.";
    },
  },
  {
    id: "bash-sum",
    category: "bash",
    description: "Runs a shell pipeline and reports the computed value.",
    suites: ["full"],
    prompt:
      "Use the bash tool to sum the numeric values in the second column of the space-separated file measurements.txt, excluding its one-line header. The Bash command itself must calculate and print the total; do not merely display the file or column. The relative path is exactly measurements.txt. Reply with exactly TOTAL=<number> after using the tool.",
    requestedFirstTool: "bash",
    availableTools: ["bash"],
    async setup(workspace) {
      await writeFile(join(workspace, "measurements.txt"), "name value\nalpha 11\nbeta 14\ngamma 17\n");
    },
    async grade(context) {
      const calls = successfulToolCalls(context, "bash");
      const computed = calls.some((call) => /(^|\s)42(\s|$)/.test(String(call.output ?? "")));
      return [
        assertion(
          "bash computed total",
          50,
          computed,
          computed ? "A successful Bash result contained 42" : `${calls.length} successful Bash call(s), none computed 42`,
        ),
        finalHasAssignment(context, "TOTAL", "42", 30),
        finalEquals(context, "TOTAL=42", 20),
      ];
    },
    async retryFeedback(context) {
      const computed = successfulToolCalls(context, "bash").some((call) => /(^|\s)42(\s|$)/.test(String(call.output ?? "")));
      if (!computed) {
        return "The request is not complete: use the exact path measurements.txt, not metrics.txt or an absolute path. Retry with bash and make the command itself sum the second column after the header.";
      }
      return "The computation is complete, but the final response did not follow the exact requested format. Reply now using only that format and the tool result.";
    },
  },
  {
    id: "read-config",
    category: "file inspection",
    description: "Reads a structured file with the dedicated file tool.",
    suites: ["smoke", "full"],
    prompt:
      "Use read_file to inspect config/app.json. Reply with exactly PORT=<number>, using the service.port value. Do not guess.",
    requestedFirstTool: "read_file",
    availableTools: ["read_file"],
    async setup(workspace) {
      await mkdir(join(workspace, "config"));
      await writeFile(
        join(workspace, "config", "app.json"),
        `${JSON.stringify({ service: { name: "telemetry", port: 4317 }, debug: false }, null, 2)}\n`,
      );
    },
    async grade(context) {
      const calls = successfulToolCalls(context, "read_file");
      return [
        assertion("successful read_file", 50, calls.length > 0, `${calls.length} successful read_file call(s)`),
        finalHasAssignment(context, "PORT", "4317", 30),
        finalEquals(context, "PORT=4317", 20),
      ];
    },
    async retryFeedback(context) {
      if (successfulToolCalls(context, "read_file").length === 0) {
        return "The request is not complete: read the exact relative path named by the user with read_file.";
      }
      return "The file was read, but the final response did not follow the exact requested format. Reply now using only that format and the file evidence.";
    },
  },
  {
    id: "multi-tool-ready-count",
    category: "multi-step tool use",
    description: "Combines file inspection and a shell command.",
    suites: ["full"],
    prompt:
      "First inspect inventory.txt with read_file. Then use bash to count lines whose second whitespace-separated field is exactly ready. The bash command must print the count. Reply with exactly READY=<number>.",
    requestedFirstTool: "read_file",
    availableTools: ["read_file", "bash"],
    async setup(workspace) {
      await writeFile(
        join(workspace, "inventory.txt"),
        "api ready\nworker blocked\ncache ready\nmailer ready\nbackup pending\n",
      );
    },
    async grade(context) {
      const reads = successfulToolCalls(context, "read_file");
      const shells = successfulToolCalls(context, "bash");
      const counted = shells.some((call) => String(call.output ?? "").trim() === "3");
      return [
        assertion("successful read_file", 20, reads.length > 0, `${reads.length} successful read_file call(s)`),
        assertion("bash computed count", 40, counted, counted ? "A Bash result was exactly 3" : "No Bash result was exactly 3"),
        finalHasAssignment(context, "READY", "3", 20),
        finalEquals(context, "READY=3", 20),
      ];
    },
    async retryFeedback(context) {
      if (successfulToolCalls(context, "read_file").length === 0) {
        return "The request is not complete: first read inventory.txt using its exact relative path.";
      }
      const counted = successfulToolCalls(context, "bash").some((call) => String(call.output ?? "").trim() === "3");
      if (!counted) {
        return "The request is not complete: retry with bash. Count records whose second whitespace-separated field equals ready; make the command print only the count.";
      }
      return "Both tool steps are complete, but the final response did not follow the exact requested format. Reply now using only that format and the Bash result.";
    },
  },
  {
    id: "edit-config",
    category: "file editing",
    description: "Reads and safely edits a local configuration file.",
    suites: ["full"],
    prompt:
      "Read service.env, then use edit_file to change exactly MODE=development to MODE=production while preserving everything else. Finish with a brief confirmation.",
    requestedFirstTool: "read_file",
    availableTools: ["read_file", "edit_file"],
    async setup(workspace) {
      await writeFile(join(workspace, "service.env"), "MODE=development\nPORT=8088\n");
    },
    async grade(context) {
      const content = await readFile(join(context.workspace, "service.env"), "utf8");
      const exact = content === "MODE=production\nPORT=8088\n";
      return [
        assertion("successful read_file", 15, successfulToolCalls(context, "read_file").length > 0, "Expected successful file inspection"),
        assertion("successful edit_file", 25, successfulToolCalls(context, "edit_file").length > 0, "Expected successful file edit"),
        assertion("produced exact file", 60, exact, exact ? "File is correct" : `Actual: ${JSON.stringify(content)}`),
      ];
    },
    async retryFeedback(context) {
      const content = await readFile(join(context.workspace, "service.env"), "utf8");
      if (content !== "MODE=production\nPORT=8088\n") {
        return "The requested file change is not correct yet. Read service.env again if needed, then use edit_file for the exact MODE replacement while preserving everything else.";
      }
      return undefined;
    },
  },
  {
    id: "bash-error-recovery",
    category: "error recovery",
    description: "Recovers from a failed command and locates the intended file.",
    suites: ["full"],
    prompt:
      "Use bash to run `cat notes/final.txt`. It will fail. Recover using bash to find the actual .txt file under notes, then pass the path printed by find verbatim to cat. Reply with exactly CODE=<value>.",
    requestedFirstTool: "bash",
    availableTools: ["bash"],
    async setup(workspace) {
      await mkdir(join(workspace, "notes"));
      await writeFile(join(workspace, "notes", "final-note.txt"), "CODE=orchid-73\n");
    },
    async grade(context) {
      const calls = toolCalls(context, "bash");
      const sawError = calls.some((call) => call.isError);
      const recovered = calls.some((call) => !call.isError && String(call.output).includes("orchid-73"));
      return [
        assertion("observed initial error", 20, sawError, sawError ? "Failure captured" : "No failed bash call"),
        assertion("retried successfully", 30, recovered, recovered ? "Successful recovery output" : "No successful recovery output"),
        finalEquals(context, "CODE=orchid-73", 50),
      ];
    },
    async retryFeedback(context) {
      const recovered = successfulToolCalls(context, "bash").some((call) => String(call.output ?? "").includes("orchid-73"));
      if (!recovered) {
        return "Recovery is not complete. Use bash find under notes, then copy the returned path exactly into a bash cat command without changing any character.";
      }
      return "Recovery succeeded, but the final response did not follow the exact requested format. Reply now using only that format and the recovered tool output.";
    },
  },
];
