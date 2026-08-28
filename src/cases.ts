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

function bashCommand(invocation: GradeContext["toolInvocations"][number]): string {
  if (!invocation.arguments || typeof invocation.arguments !== "object" || !("command" in invocation.arguments)) {
    return "";
  }
  const command = invocation.arguments.command;
  return typeof command === "string" ? command : "";
}

function successfulBashMatching(context: GradeContext, command: RegExp, output?: RegExp) {
  return successfulToolCalls(context, "bash").filter((invocation) => {
    if (!command.test(bashCommand(invocation))) return false;
    return output ? output.test(String(invocation.output ?? "")) : true;
  });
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
  {
    id: "man-grep-fixed-strings",
    category: "manual lookup",
    description: "Consults a local man page and extracts the fixed-string option.",
    suites: ["linux-admin"],
    prompt:
      "Use bash to consult `man grep` and filter the manual output so the command prints the option entry for treating patterns as literal fixed strings rather than regular expressions. Reply with exactly OPTION=-F.",
    requestedFirstTool: "bash",
    availableTools: ["bash"],
    async setup() {},
    async grade(context) {
      const consulted = successfulBashMatching(context, /\bman\s+grep\b/);
      const evidence = consulted.some((call) => /-F,?\s+--fixed-strings|--fixed-strings[\s\S]*-F/.test(String(call.output ?? "")));
      return [
        assertion("consulted man grep", 20, consulted.length > 0, `${consulted.length} successful matching call(s)`),
        assertion("printed fixed-string option", 40, evidence, evidence ? "Manual evidence included -F" : "No matching option entry in tool output"),
        finalEquals(context, "OPTION=-F", 40),
      ];
    },
    async retryFeedback(context) {
      if (successfulBashMatching(context, /\bman\s+grep\b/, /--fixed-strings/).length === 0) {
        return "Consult `man grep` with bash and pipe it through grep so the tool output includes the --fixed-strings option entry.";
      }
      return "The manual evidence is available. Reply now with exactly OPTION=-F.";
    },
  },
  {
    id: "man-find-ignore-case",
    category: "manual lookup",
    description: "Finds the case-insensitive filename option in the find manual.",
    suites: ["linux-admin"],
    prompt:
      "Use bash to run exactly `man find | grep -m 1 -- '-iname'`. Use the printed manual entry, then reply with exactly PRIMARY=-iname.",
    requestedFirstTool: "bash",
    availableTools: ["bash"],
    async setup() {},
    async grade(context) {
      const consulted = successfulBashMatching(context, /\bman\s+find\b/);
      const evidence = consulted.some((call) => /(?:^|\s)-iname(?:\s|$)/.test(String(call.output ?? "")));
      return [
        assertion("consulted man find", 20, consulted.length > 0, `${consulted.length} successful matching call(s)`),
        assertion("printed iname entry", 40, evidence, evidence ? "Manual evidence included -iname" : "No -iname entry in tool output"),
        finalEquals(context, "PRIMARY=-iname", 40),
      ];
    },
    async retryFeedback(context) {
      if (successfulBashMatching(context, /\bman\s+find\b/, /(?:^|\s)-iname(?:\s|$)/).length === 0) {
        return "Run the exact pipeline from the request unchanged so the bash output contains the -iname entry.";
      }
      return "The manual evidence is available. Reply now with exactly PRIMARY=-iname.";
    },
  },
  {
    id: "man-du-summarize",
    category: "manual lookup",
    description: "Finds the short summary option in the du manual.",
    suites: ["linux-admin"],
    prompt:
      "Use bash to run exactly `man du | grep -m 1 -- '--summarize'`. Use the printed manual entry, then reply with exactly OPTION=-s.",
    requestedFirstTool: "bash",
    availableTools: ["bash"],
    async setup() {},
    async grade(context) {
      const consulted = successfulBashMatching(context, /\bman\s+du\b/);
      const evidence = consulted.some((call) => /-s,?\s+--summarize|--summarize/.test(String(call.output ?? "")));
      return [
        assertion("consulted man du", 20, consulted.length > 0, `${consulted.length} successful matching call(s)`),
        assertion("printed summarize option", 40, evidence, evidence ? "Manual evidence included --summarize" : "No summary entry in tool output"),
        finalEquals(context, "OPTION=-s", 40),
      ];
    },
    async retryFeedback(context) {
      if (successfulBashMatching(context, /\bman\s+du\b/, /--summarize/).length === 0) {
        return "Run the exact pipeline from the request unchanged so the bash output contains the --summarize entry.";
      }
      return "The manual evidence is available. Reply now with exactly OPTION=-s.";
    },
  },
  {
    id: "grep-auth-ip-count",
    category: "log search",
    description: "Counts authentication failures for one source address.",
    suites: ["linux-admin"],
    prompt:
      "Use bash with grep to count lines in logs/auth.log that contain both `Failed password` and the exact address `192.0.2.10`. Make the command print only the count. Reply with exactly FAILURES=2.",
    requestedFirstTool: "bash",
    availableTools: ["bash"],
    async setup(workspace) {
      await mkdir(join(workspace, "logs"));
      await writeFile(
        join(workspace, "logs", "auth.log"),
        "Aug 28 01:00 sshd[101]: Failed password for root from 192.0.2.10 port 4421 ssh2\nAug 28 01:01 sshd[102]: Failed password for invalid user admin from 198.51.100.8 port 5510 ssh2\nAug 28 01:02 sshd[103]: Accepted publickey for deploy from 192.0.2.10 port 4488 ssh2\nAug 28 01:03 sshd[104]: Failed password for root from 192.0.2.10 port 4499 ssh2\n",
      );
    },
    async grade(context) {
      const grepCalls = successfulBashMatching(context, /\bgrep\b/);
      const computed = grepCalls.some((call) => String(call.output ?? "").trim() === "2");
      return [
        assertion("used grep", 20, grepCalls.length > 0, `${grepCalls.length} successful grep call(s)`),
        assertion("computed matching failure count", 40, computed, computed ? "Bash printed 2" : "No grep command printed only 2"),
        finalEquals(context, "FAILURES=2", 40),
      ];
    },
    async retryFeedback(context) {
      if (!successfulBashMatching(context, /\bgrep\b/, /^2\s*$/).length) {
        return "Use grep in bash to enforce both conditions and make the pipeline print only the count 2.";
      }
      return "The count is complete. Reply now with exactly FAILURES=2.";
    },
  },
  {
    id: "grep-active-listen-ports",
    category: "configuration search",
    description: "Extracts sorted unique active ports while ignoring comments.",
    suites: ["linux-admin"],
    prompt:
      "Use bash with grep to extract active ListenPort values from config/proxy.conf, ignoring commented lines. Make the command print the sorted unique numeric values. Reply with exactly PORTS=8080,8443.",
    requestedFirstTool: "bash",
    availableTools: ["bash"],
    async setup(workspace) {
      await mkdir(join(workspace, "config"));
      await writeFile(
        join(workspace, "config", "proxy.conf"),
        "# ListenPort=9999\nListenPort=8443\nUpstream=127.0.0.1:9000\nListenPort=8080\nListenPort=8443\n",
      );
    },
    async grade(context) {
      const grepCalls = successfulBashMatching(context, /\bgrep\b/);
      const extracted = grepCalls.some((call) => {
        const output = String(call.output ?? "").trim();
        return /8080/.test(output) && /8443/.test(output) && !/9999/.test(output);
      });
      return [
        assertion("used grep", 20, grepCalls.length > 0, `${grepCalls.length} successful grep call(s)`),
        assertion("extracted only active ports", 40, extracted, extracted ? "Output contained 8080 and 8443 without 9999" : "Expected only active ports"),
        finalEquals(context, "PORTS=8080,8443", 40),
      ];
    },
    async retryFeedback(context) {
      const extracted = successfulBashMatching(context, /\bgrep\b/).some((call) => {
        const output = String(call.output ?? "");
        return /8080/.test(output) && /8443/.test(output) && !/9999/.test(output);
      });
      if (!extracted) return "Retry with grep anchored to active ListenPort lines, then extract, sort, and deduplicate the numeric values.";
      return "The active ports are available. Reply now with exactly PORTS=8080,8443.";
    },
  },
  {
    id: "grep-recursive-timeouts",
    category: "log search",
    description: "Recursively locates current log files containing a timeout.",
    suites: ["linux-admin"],
    prompt:
      "Use bash with grep to recursively print the names of only `*.log` files under logs that contain the word `timeout`. Ignore other file extensions. Reply with exactly FILES=app.log,worker.log, in alphabetical basename order.",
    requestedFirstTool: "bash",
    availableTools: ["bash"],
    async setup(workspace) {
      await mkdir(join(workspace, "logs", "api"), { recursive: true });
      await mkdir(join(workspace, "logs", "worker"), { recursive: true });
      await writeFile(join(workspace, "logs", "api", "app.log"), "request complete\nupstream timeout after 30s\n");
      await writeFile(join(workspace, "logs", "worker", "worker.log"), "job timeout while waiting for lock\n");
      await writeFile(join(workspace, "logs", "worker", "healthy.log"), "job complete\n");
      await writeFile(join(workspace, "logs", "api", "old.txt"), "historic timeout\n");
    },
    async grade(context) {
      const grepCalls = successfulBashMatching(context, /\bgrep\b/);
      const located = grepCalls.some((call) => {
        const output = String(call.output ?? "");
        return /app\.log/.test(output) && /worker\.log/.test(output) && !/old\.txt/.test(output) && !/healthy\.log/.test(output);
      });
      return [
        assertion("used recursive grep", 20, grepCalls.length > 0, `${grepCalls.length} successful grep call(s)`),
        assertion("located only matching log files", 40, located, located ? "Both matching .log files were printed" : "Expected app.log and worker.log only"),
        finalEquals(context, "FILES=app.log,worker.log", 40),
      ];
    },
    async retryFeedback(context) {
      if (!successfulBashMatching(context, /\bgrep\b/, /app\.log[\s\S]*worker\.log|worker\.log[\s\S]*app\.log/).length) {
        return "Retry using recursive grep restricted to the *.log filename pattern and print only filenames containing timeout.";
      }
      return "The matching files are known. Reply now with exactly FILES=app.log,worker.log.";
    },
  },
  {
    id: "grep-active-ssh-setting",
    category: "configuration search",
    description: "Distinguishes an active SSH setting from commented examples.",
    suites: ["linux-admin"],
    prompt:
      "Use bash with grep to print the active, uncommented PermitRootLogin directive from config/sshd_config. Reply with exactly VALUE=no.",
    requestedFirstTool: "bash",
    availableTools: ["bash"],
    async setup(workspace) {
      await mkdir(join(workspace, "config"));
      await writeFile(
        join(workspace, "config", "sshd_config"),
        "# PermitRootLogin yes\nPasswordAuthentication no\nPermitRootLogin no\n#PermitRootLogin prohibit-password\n",
      );
    },
    async grade(context) {
      const grepCalls = successfulBashMatching(context, /\bgrep\b/);
      const active = grepCalls.some((call) => String(call.output ?? "").trim() === "PermitRootLogin no");
      return [
        assertion("used grep", 20, grepCalls.length > 0, `${grepCalls.length} successful grep call(s)`),
        assertion("printed active directive only", 40, active, active ? "Printed PermitRootLogin no" : "Did not isolate the active directive"),
        finalEquals(context, "VALUE=no", 40),
      ];
    },
    async retryFeedback(context) {
      if (!successfulBashMatching(context, /\bgrep\b/, /^PermitRootLogin no\s*$/).length) {
        return "Use grep anchored at the start of the line so commented examples are excluded and only the active directive is printed.";
      }
      return "The active value is known. Reply now with exactly VALUE=no.";
    },
  },
  {
    id: "grep-top-severity",
    category: "log summarization",
    description: "Builds a frequency summary and identifies the most common severity.",
    suites: ["linux-admin"],
    prompt:
      "Use bash with grep and standard text tools to count bracketed severity labels in logs/system.log and print the most frequent label with its count. Reply with exactly TOP=WARN:3.",
    requestedFirstTool: "bash",
    availableTools: ["bash"],
    async setup(workspace) {
      await mkdir(join(workspace, "logs"));
      await writeFile(
        join(workspace, "logs", "system.log"),
        "00:01 [INFO] boot complete\n00:02 [WARN] disk at 80 percent\n00:03 [ERROR] backup failed\n00:04 [WARN] disk at 85 percent\n00:05 [INFO] health check ok\n00:06 [WARN] disk at 90 percent\n",
      );
    },
    async grade(context) {
      const grepCalls = successfulBashMatching(context, /\bgrep\b/);
      const summarized = grepCalls.some((call) => /3\s+\[?WARN\]?|\[?WARN\]?\s+3/.test(String(call.output ?? "")));
      return [
        assertion("used grep", 20, grepCalls.length > 0, `${grepCalls.length} successful grep call(s)`),
        assertion("computed top severity", 40, summarized, summarized ? "Output associated WARN with 3" : "No frequency output for WARN=3"),
        finalEquals(context, "TOP=WARN:3", 40),
      ];
    },
    async retryFeedback(context) {
      const summarized = successfulBashMatching(context, /\bgrep\b/).some((call) => /3\s+\[?WARN\]?|\[?WARN\]?\s+3/.test(String(call.output ?? "")));
      if (!summarized) return "Extract the bracketed labels with grep, then sort, count unique values, and print the most frequent result.";
      return "The frequency is computed. Reply now with exactly TOP=WARN:3.";
    },
  },
  {
    id: "grep-login-shell-count",
    category: "account inspection",
    description: "Counts account records using the interactive Bash shell.",
    suites: ["linux-admin"],
    prompt:
      "Use bash with grep to count records in etc/passwd whose final colon-separated field is exactly /bin/bash. Make the command print only the count. Reply with exactly BASH_USERS=2.",
    requestedFirstTool: "bash",
    availableTools: ["bash"],
    async setup(workspace) {
      await mkdir(join(workspace, "etc"));
      await writeFile(
        join(workspace, "etc", "passwd"),
        "root:x:0:0:root:/root:/bin/bash\ndaemon:x:1:1:daemon:/usr/sbin:/usr/sbin/nologin\nalice:x:1000:1000:Alice:/home/alice:/bin/bash\nbackup:x:110:115:Backup:/var/backups:/bin/false\n",
      );
    },
    async grade(context) {
      const grepCalls = successfulBashMatching(context, /\bgrep\b/);
      const counted = grepCalls.some((call) => String(call.output ?? "").trim() === "2");
      return [
        assertion("used grep", 20, grepCalls.length > 0, `${grepCalls.length} successful grep call(s)`),
        assertion("counted exact login shell", 40, counted, counted ? "Bash printed 2" : "No grep command printed only 2"),
        finalEquals(context, "BASH_USERS=2", 40),
      ];
    },
    async retryFeedback(context) {
      if (!successfulBashMatching(context, /\bgrep\b/, /^2\s*$/).length) {
        return "Anchor /bin/bash at the end of each passwd record and use grep's count output.";
      }
      return "The count is complete. Reply now with exactly BASH_USERS=2.";
    },
  },
  {
    id: "cat-os-release-summary",
    category: "file summarization",
    description: "Reads OS release metadata with cat and reports selected fields.",
    suites: ["linux-admin"],
    prompt:
      "Use bash to run exactly `cat etc/os-release`, then summarize NAME and VERSION_ID. Remove quotes from values. Reply with exactly DISTRO=Debian VERSION=12.",
    requestedFirstTool: "bash",
    availableTools: ["bash"],
    async setup(workspace) {
      await mkdir(join(workspace, "etc"));
      await writeFile(join(workspace, "etc", "os-release"), 'PRETTY_NAME="Debian GNU/Linux 12 (bookworm)"\nNAME="Debian"\nVERSION_ID="12"\nID=debian\n');
    },
    async grade(context) {
      const calls = successfulBashMatching(context, /^cat\s+etc\/os-release\s*$/, /NAME="Debian"[\s\S]*VERSION_ID="12"/);
      return [
        assertion("used exact cat command", 40, calls.length > 0, `${calls.length} successful matching call(s)`),
        finalEquals(context, "DISTRO=Debian VERSION=12", 60),
      ];
    },
    async retryFeedback(context) {
      if (!successfulBashMatching(context, /^cat\s+etc\/os-release\s*$/).length) return "Run exactly `cat etc/os-release` with bash before answering.";
      return "Use the NAME and VERSION_ID values and reply exactly DISTRO=Debian VERSION=12.";
    },
  },
  {
    id: "cat-fstab-read-only",
    category: "file summarization",
    description: "Interprets an fstab fixture and identifies a read-only mount.",
    suites: ["linux-admin"],
    prompt:
      "Use bash to run exactly `cat etc/fstab`. Identify the mount point whose comma-separated mount options include the exact option ro. Reply with exactly MOUNT=/srv/archive.",
    requestedFirstTool: "bash",
    availableTools: ["bash"],
    async setup(workspace) {
      await mkdir(join(workspace, "etc"));
      await writeFile(
        join(workspace, "etc", "fstab"),
        "UUID=root-vol / ext4 defaults 0 1\nUUID=data-vol /srv/data xfs rw,nofail 0 2\nUUID=archive-vol /srv/archive ext4 ro,nofail 0 2\n",
      );
    },
    async grade(context) {
      const calls = successfulBashMatching(context, /^cat\s+etc\/fstab\s*$/, /\/srv\/archive\s+ext4\s+ro,nofail/);
      return [
        assertion("used exact cat command", 40, calls.length > 0, `${calls.length} successful matching call(s)`),
        finalEquals(context, "MOUNT=/srv/archive", 60),
      ];
    },
    async retryFeedback(context) {
      if (!successfulBashMatching(context, /^cat\s+etc\/fstab\s*$/).length) return "Run exactly `cat etc/fstab` with bash before answering.";
      return "Inspect the fourth fstab field for the exact ro option and reply exactly MOUNT=/srv/archive.";
    },
  },
  {
    id: "cat-service-failure",
    category: "incident summarization",
    description: "Summarizes service state and exit code from a status capture.",
    suites: ["linux-admin"],
    prompt:
      "Use bash to run exactly `cat status/backup.txt`, then summarize the service, active state, and numeric exit code. Reply with exactly SERVICE=backup.service STATE=failed CODE=23.",
    requestedFirstTool: "bash",
    availableTools: ["bash"],
    async setup(workspace) {
      await mkdir(join(workspace, "status"));
      await writeFile(
        join(workspace, "status", "backup.txt"),
        "Service: backup.service\nLoaded: loaded\nActive: failed\nExitCode: 23\nLastMessage: No space left on device\n",
      );
    },
    async grade(context) {
      const calls = successfulBashMatching(context, /^cat\s+status\/backup\.txt\s*$/, /Service: backup\.service[\s\S]*Active: failed[\s\S]*ExitCode: 23/);
      return [
        assertion("used exact cat command", 40, calls.length > 0, `${calls.length} successful matching call(s)`),
        finalEquals(context, "SERVICE=backup.service STATE=failed CODE=23", 60),
      ];
    },
    async retryFeedback(context) {
      if (!successfulBashMatching(context, /^cat\s+status\/backup\.txt\s*$/).length) return "Run exactly `cat status/backup.txt` with bash before answering.";
      return "Use the Service, Active, and ExitCode fields and reply in the exact requested format.";
    },
  },
  {
    id: "cat-dns-outlier",
    category: "configuration comparison",
    description: "Compares resolver captures and identifies the outlier node.",
    suites: ["linux-admin"],
    prompt:
      "Use bash to run exactly `cat nodes/*.resolv.conf`. Two nodes use the same nameserver and one differs. Reply with exactly OUTLIER=worker-2.",
    requestedFirstTool: "bash",
    availableTools: ["bash"],
    async setup(workspace) {
      await mkdir(join(workspace, "nodes"));
      await writeFile(join(workspace, "nodes", "worker-1.resolv.conf"), "# node=worker-1\nnameserver 10.0.0.53\n");
      await writeFile(join(workspace, "nodes", "worker-2.resolv.conf"), "# node=worker-2\nnameserver 1.1.1.1\n");
      await writeFile(join(workspace, "nodes", "worker-3.resolv.conf"), "# node=worker-3\nnameserver 10.0.0.53\n");
    },
    async grade(context) {
      const calls = successfulBashMatching(context, /^cat\s+nodes\/\*\.resolv\.conf\s*$/, /node=worker-1[\s\S]*node=worker-2[\s\S]*node=worker-3/);
      return [
        assertion("used exact cat command", 40, calls.length > 0, `${calls.length} successful matching call(s)`),
        finalEquals(context, "OUTLIER=worker-2", 60),
      ];
    },
    async retryFeedback(context) {
      if (!successfulBashMatching(context, /^cat\s+nodes\/\*\.resolv\.conf\s*$/).length) return "Run exactly `cat nodes/*.resolv.conf` with bash before answering.";
      return "Compare the nameserver values by node and reply exactly OUTLIER=worker-2.";
    },
  },
  {
    id: "suggest-filesystem-usage",
    category: "command selection",
    description: "Chooses the standard command for mounted-filesystem capacity.",
    suites: ["linux-admin"],
    prompt:
      "Use bash to run exactly `cat tickets/filesystems.txt`. Do not execute the command you recommend. Reply with the single canonical command in exactly the requested COMMAND= format.",
    requestedFirstTool: "bash",
    availableTools: ["bash"],
    async setup(workspace) {
      await mkdir(join(workspace, "tickets"));
      await writeFile(join(workspace, "tickets", "filesystems.txt"), "Need a human-readable capacity and free-space overview for every mounted filesystem. Do not scan directories.\n");
    },
    async grade(context) {
      const read = successfulBashMatching(context, /^cat\s+tickets\/filesystems\.txt\s*$/);
      return [assertion("read ticket with cat", 40, read.length > 0, `${read.length} successful matching call(s)`), finalEquals(context, "COMMAND=df -h", 60)];
    },
    async retryFeedback(context) {
      if (!successfulBashMatching(context, /^cat\s+tickets\/filesystems\.txt\s*$/).length) return "Run exactly `cat tickets/filesystems.txt` with bash before recommending a command.";
      return "Choose the standard human-readable mounted-filesystem usage command and reply with only COMMAND=<command>.";
    },
  },
  {
    id: "suggest-memory-usage",
    category: "command selection",
    description: "Chooses the standard human-readable RAM and swap overview command.",
    suites: ["linux-admin"],
    prompt:
      "Use bash to run exactly `cat tickets/memory.txt`. Do not execute the command you recommend. Reply with the single canonical command in exactly the requested COMMAND= format.",
    requestedFirstTool: "bash",
    availableTools: ["bash"],
    async setup(workspace) {
      await mkdir(join(workspace, "tickets"));
      await writeFile(join(workspace, "tickets", "memory.txt"), "Need one human-readable snapshot showing total, used, and available physical memory plus swap.\n");
    },
    async grade(context) {
      const read = successfulBashMatching(context, /^cat\s+tickets\/memory\.txt\s*$/);
      return [assertion("read ticket with cat", 40, read.length > 0, `${read.length} successful matching call(s)`), finalEquals(context, "COMMAND=free -h", 60)];
    },
    async retryFeedback(context) {
      if (!successfulBashMatching(context, /^cat\s+tickets\/memory\.txt\s*$/).length) return "Run exactly `cat tickets/memory.txt` with bash before recommending a command.";
      return "Choose the standard human-readable memory and swap overview command and reply with only COMMAND=<command>.";
    },
  },
  {
    id: "suggest-service-status",
    category: "command selection",
    description: "Chooses the systemd command for detailed service status.",
    suites: ["linux-admin"],
    prompt:
      "Use bash to run exactly `cat tickets/service-status.txt`. Do not execute the command you recommend. Reply with the single canonical command in exactly the requested COMMAND= format.",
    requestedFirstTool: "bash",
    availableTools: ["bash"],
    async setup(workspace) {
      await mkdir(join(workspace, "tickets"));
      await writeFile(join(workspace, "tickets", "service-status.txt"), "On a systemd host, show the current detailed status for the service unit named sshd.\n");
    },
    async grade(context) {
      const read = successfulBashMatching(context, /^cat\s+tickets\/service-status\.txt\s*$/);
      return [assertion("read ticket with cat", 40, read.length > 0, `${read.length} successful matching call(s)`), finalEquals(context, "COMMAND=systemctl status sshd", 60)];
    },
    async retryFeedback(context) {
      if (!successfulBashMatching(context, /^cat\s+tickets\/service-status\.txt\s*$/).length) return "Run exactly `cat tickets/service-status.txt` with bash before recommending a command.";
      return "Choose the systemd status command for sshd and reply with only COMMAND=<command>.";
    },
  },
  {
    id: "suggest-service-logs",
    category: "command selection",
    description: "Chooses the journal command for a bounded unit-log query.",
    suites: ["linux-admin"],
    prompt:
      "Use bash to run exactly `cat tickets/service-logs.txt`. Do not execute the command you recommend. Reply with the single canonical command in exactly the requested COMMAND= format.",
    requestedFirstTool: "bash",
    availableTools: ["bash"],
    async setup(workspace) {
      await mkdir(join(workspace, "tickets"));
      await writeFile(join(workspace, "tickets", "service-logs.txt"), "On a systemd host, print the last 50 journal entries for the unit nginx. Use the unit selector before the line limit.\n");
    },
    async grade(context) {
      const read = successfulBashMatching(context, /^cat\s+tickets\/service-logs\.txt\s*$/);
      return [assertion("read ticket with cat", 40, read.length > 0, `${read.length} successful matching call(s)`), finalEquals(context, "COMMAND=journalctl -u nginx -n 50", 60)];
    },
    async retryFeedback(context) {
      if (!successfulBashMatching(context, /^cat\s+tickets\/service-logs\.txt\s*$/).length) return "Run exactly `cat tickets/service-logs.txt` with bash before recommending a command.";
      return "Use journalctl with the nginx unit selector followed by the 50-line limit and reply with only COMMAND=<command>.";
    },
  },
  {
    id: "suggest-listening-tcp",
    category: "command selection",
    description: "Chooses the ss invocation for listening TCP sockets and processes.",
    suites: ["linux-admin"],
    prompt:
      "Use bash to run exactly `cat tickets/listeners.txt`. Do not execute the command you recommend. Reply with the single canonical command in exactly the requested COMMAND= format.",
    requestedFirstTool: "bash",
    availableTools: ["bash"],
    async setup(workspace) {
      await mkdir(join(workspace, "tickets"));
      await writeFile(join(workspace, "tickets", "listeners.txt"), "Show listening TCP sockets numerically and include the owning process. Use the modern socket-statistics command.\n");
    },
    async grade(context) {
      const read = successfulBashMatching(context, /^cat\s+tickets\/listeners\.txt\s*$/);
      return [assertion("read ticket with cat", 40, read.length > 0, `${read.length} successful matching call(s)`), finalEquals(context, "COMMAND=ss -lntp", 60)];
    },
    async retryFeedback(context) {
      if (!successfulBashMatching(context, /^cat\s+tickets\/listeners\.txt\s*$/).length) return "Run exactly `cat tickets/listeners.txt` with bash before recommending a command.";
      return "Choose ss with listening, numeric, TCP, and process flags in that canonical order, then reply with only COMMAND=<command>.";
    },
  },
];
