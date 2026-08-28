import { readFile, readdir, writeFile } from "node:fs/promises";
import { basename, isAbsolute, relative, resolve, sep } from "node:path";
import type { AgentTool } from "@mariozechner/pi-agent-core";
import { Type } from "typebox";

const MAX_TOOL_OUTPUT = 4_096;
const BASH_TIMEOUT_MS = 5_000;
const RECOMMENDATION_ONLY_COMMANDS = new Set(["df", "free", "journalctl", "ss", "systemctl"]);
const ALLOWED_COMMANDS = new Set([
  "awk",
  "cat",
  "cut",
  "find",
  "grep",
  "head",
  "ls",
  "man",
  "pwd",
  "rg",
  "sed",
  "sha256sum",
  "sort",
  "tail",
  "tr",
  "uniq",
  "wc",
  "whatis",
]);

function truncate(value: string): string {
  if (value.length <= MAX_TOOL_OUTPUT) return value;
  return `${value.slice(0, MAX_TOOL_OUTPUT)}\n[output truncated]`;
}

export function normalizeMiniCPMBashCommand(command: string): string {
  return command.replace(/\s*\]?\s*<\/param>\s*<\/function>\s*$/i, "").trim();
}

export function resolveWorkspacePath(workspace: string, requestedPath: string): string {
  if (!requestedPath || isAbsolute(requestedPath)) {
    const suggestion = requestedPath.startsWith("/workspace/")
      ? requestedPath.slice("/workspace/".length)
      : basename(requestedPath);
    throw new Error(
      `Absolute path ${JSON.stringify(requestedPath)} is not allowed. Retry with the relative path ${JSON.stringify(suggestion)}; do not add /workspace or another prefix.`,
    );
  }
  const target = resolve(workspace, requestedPath);
  const inside = target === workspace || target.startsWith(`${workspace}${sep}`);
  if (!inside || relative(workspace, target).startsWith("..")) {
    throw new Error("path escapes the evaluation workspace");
  }
  return target;
}

export function validateBashCommand(command: string): void {
  if (!command.trim() || command.length > 1_000) throw new Error("command must contain 1-1000 characters");
  if (/[\0\r\n]/.test(command)) throw new Error("multi-line commands are not allowed");
  const requestedCommand = command.trim().match(/^([A-Za-z0-9._-]+)/)?.[1];
  if (requestedCommand && RECOMMENDATION_ONLY_COMMANDS.has(requestedCommand)) {
    throw new Error(
      `command ${JSON.stringify(requestedCommand)} is recommendation-only in this harness. Do not execute it; return the recommended command as the final answer.`,
    );
  }
  if (/\bawk\s+"[^"]*\$[0-9]/.test(command)) {
    throw new Error("Bash expands awk field variables such as $2 inside double quotes. Retry with the awk program in single quotes.");
  }
  if (/`|\$\(|\$\{|\.{2}(?:\/|$)|(?:^|\s)~(?:\/|\s|$)/.test(command)) {
    throw new Error("command contains a blocked shell construct or path");
  }
  if (/(?:^|[\s'"=])\//.test(command)) {
    const suggestion = command.replaceAll("/workspace/", "");
    throw new Error(
      suggestion === command
        ? "Absolute paths are not allowed. Retry with the exact relative path supplied by the user, without adding a directory prefix."
        : `Absolute paths are not allowed. Retry with this relative-path command: ${suggestion}`,
    );
  }

  const segments: string[] = [];
  let segment = "";
  let quote: "'" | '"' | undefined;
  for (let index = 0; index < command.length; index += 1) {
    const character = command[index];
    if (quote) {
      segment += character;
      if (character === quote) quote = undefined;
      continue;
    }
    if (character === "'" || character === '"') {
      quote = character;
      segment += character;
      continue;
    }
    if (character === "<" || character === ">") {
      throw new Error("Input and output redirection are not allowed. Retry by printing the result to stdout without < or >.");
    }
    if (character === ";" || character === "|" || (character === "&" && command[index + 1] === "&")) {
      segments.push(segment);
      segment = "";
      if ((character === "|" || character === "&") && command[index + 1] === character) index += 1;
      continue;
    }
    segment += character;
  }
  if (quote) throw new Error("command contains an unterminated quote");
  segments.push(segment);

  for (const segment of segments) {
    const firstToken = segment.trim().match(/^([A-Za-z0-9._-]+)/)?.[1];
    if (!firstToken || !ALLOWED_COMMANDS.has(firstToken)) {
      if (firstToken === "bash") {
        throw new Error('Do not prefix the command with "bash -c". Retry by passing only the inner command directly.');
      }
      throw new Error(`command ${JSON.stringify(firstToken ?? segment.trim())} is not in the read-only command allowlist`);
    }
  }
}

export async function runBash(workspace: string, command: string, signal?: AbortSignal) {
  validateBashCommand(command);
  const subprocess = Bun.spawn(["bash", "--noprofile", "--norc", "-c", command], {
    cwd: workspace,
    env: {
      PATH: process.env.PATH ?? "/usr/bin:/bin",
      LANG: "C.UTF-8",
      MANPAGER: "cat",
      PAGER: "cat",
      MANWIDTH: "100",
      SYSTEMD_PAGER: "cat",
    },
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
  const stdoutPromise = new Response(subprocess.stdout).text();
  const stderrPromise = new Response(subprocess.stderr).text();
  const abort = () => subprocess.kill("SIGTERM");
  signal?.addEventListener("abort", abort, { once: true });
  const timer = setTimeout(abort, BASH_TIMEOUT_MS);

  try {
    const exitCode = await subprocess.exited;
    const [stdout, stderr] = await Promise.all([stdoutPromise, stderrPromise]);
    const combined = truncate([stdout.trimEnd(), stderr.trimEnd()].filter(Boolean).join("\n"));
    if (signal?.aborted) throw new Error("bash command aborted");
    const upstreamFileError = /No such file or directory|cannot open (?:file )?['`]?[^\n]+(?:for reading)?/i.test(stderr);
    if (exitCode !== 0 || upstreamFileError) {
      const guidance = /No such file or directory/.test(combined)
        ? " If the task asks you to recover or locate a file, use find or ls next instead of guessing another path."
        : /Is a directory/.test(combined)
          ? " Use find or ls to inspect a directory; do not pass the directory itself to cat or read_file."
          : /unexpected token [`']\)'/.test(combined)
            ? " Remove the unmatched trailing ) and retry the corrected command."
          : "";
      const status = exitCode === 0 ? "pipeline contained an upstream file error" : `bash exited ${exitCode}`;
      throw new Error(`${status}: ${combined || "no output"}.${guidance}`);
    }
    return { output: combined || "(no output)", exitCode };
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", abort);
  }
}

export function createTools(workspace: string): AgentTool[] {
  const bashParameters = Type.Object({
    command: Type.String({
      description: "The direct command, for example: awk '...' file.txt. Never wrap it in bash -c.",
    }),
  });
  const bash: AgentTool<typeof bashParameters> = {
    name: "bash",
    label: "Bash",
    description:
      "Run one read-only command in the current workspace. Pass it directly, never through bash -c. Use relative paths. Standard text tools, pipes, and && are available.",
    parameters: bashParameters,
    executionMode: "sequential",
    async execute(_toolCallId, params, signal) {
      try {
        const command = normalizeMiniCPMBashCommand(params.command);
        const result = await runBash(workspace, command, signal);
        return {
          content: [{ type: "text", text: result.output }],
          details: { command, ...(command === params.command ? {} : { rawCommand: params.command }), ...result },
        };
      } catch (caught) {
        const message = caught instanceof Error ? caught.message : String(caught);
        if (/Absolute paths|No such file or directory/.test(message)) {
          const entries = (await readdir(workspace, { recursive: true })).sort().slice(0, 32);
          throw new Error(`${message} Workspace entries: ${entries.join(", ") || "(empty)"}`);
        }
        throw caught;
      }
    },
  };

  const readFileParameters = Type.Object({
    path: Type.String({ description: "The exact relative path from the request; never add /workspace or another prefix." }),
  });
  const readFileTool: AgentTool<typeof readFileParameters> = {
    name: "read_file",
    label: "Read file",
    description: "Read a UTF-8 text file using the exact relative path from the request. Never add /workspace or another prefix.",
    parameters: readFileParameters,
    executionMode: "sequential",
    async execute(_toolCallId, params) {
      const path = resolveWorkspacePath(workspace, params.path);
      const content = truncate(await readFile(path, "utf8"));
      return { content: [{ type: "text", text: content }], details: { path: params.path, bytes: content.length } };
    },
  };

  const writeFileParameters = Type.Object({
    path: Type.String({ description: "The exact relative path from the request; never add /workspace or another prefix." }),
    content: Type.String({
      description: "Complete raw replacement text. Use actual newlines in XML parameter text, not literal backslash-n sequences.",
    }),
  });
  const writeFileTool: AgentTool<typeof writeFileParameters> = {
    name: "write_file",
    label: "Write file",
    description:
      "Replace a UTF-8 text file using its relative workspace path and complete raw content. Preserve unrelated text and a final newline.",
    parameters: writeFileParameters,
    executionMode: "sequential",
    async execute(_toolCallId, params) {
      if (params.content.length > 16_384) throw new Error("file content exceeds 16 KiB limit");
      const path = resolveWorkspacePath(workspace, params.path);
      await writeFile(path, params.content, { encoding: "utf8", flag: "w" });
      return {
        content: [{ type: "text", text: `Wrote ${params.content.length} bytes to ${params.path}` }],
        details: { path: params.path, bytes: params.content.length },
      };
    },
  };

  const editFileParameters = Type.Object({
    path: Type.String({ description: "The exact relative path from the request; never add /workspace or another prefix." }),
    oldText: Type.String({ description: "Exact existing text to replace" }),
    newText: Type.String({ description: "Exact replacement text" }),
  });
  const editFileTool: AgentTool<typeof editFileParameters> = {
    name: "edit_file",
    label: "Edit file",
    description: "Replace exactly one occurrence of oldText with newText while preserving the rest of a UTF-8 file.",
    parameters: editFileParameters,
    executionMode: "sequential",
    async execute(_toolCallId, params) {
      const path = resolveWorkspacePath(workspace, params.path);
      const content = await readFile(path, "utf8");
      const first = content.indexOf(params.oldText);
      if (first < 0) throw new Error("oldText was not found; read the file and retry with an exact substring");
      if (content.indexOf(params.oldText, first + params.oldText.length) >= 0) {
        throw new Error("oldText occurs more than once; provide a larger unique substring");
      }
      const updated = `${content.slice(0, first)}${params.newText}${content.slice(first + params.oldText.length)}`;
      await writeFile(path, updated, { encoding: "utf8", flag: "w" });
      return {
        content: [{ type: "text", text: `Replaced one occurrence in ${params.path}` }],
        details: { path: params.path, oldText: params.oldText, newText: params.newText },
      };
    },
  };

  return [bash, readFileTool, editFileTool, writeFileTool];
}
