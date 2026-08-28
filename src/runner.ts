import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { Agent, type AgentMessage } from "@mariozechner/pi-agent-core";
import {
  createAssistantMessageEventStream,
  streamSimple,
  type AssistantMessage,
  type AssistantMessageEventStream,
  type Model,
} from "@mariozechner/pi-ai";
import { createTools } from "./tools";
import type {
  AssertionResult,
  CaseResult,
  EvalCase,
  EvalReport,
  RunConfig,
  SuiteName,
  ToolInvocation,
} from "./types";

const MINIMAL_SYSTEM_PROMPT = `You are a coding agent working in a Linux Bash environment.
Use the available tools to follow the user's request. The current working directory is the workspace root, and all paths are relative to it.
When asked to compute with a tool, make that tool output the computed result rather than calculating it from inspection alone.
Never invent tool output.`;

const CONCISE_SYSTEM_PROMPT = `You are a coding agent working in a Linux Bash environment.
Act with the requested tools immediately; do not describe intended actions.
The current directory is the workspace root. Use named relative paths exactly and never add /workspace.
When counting matches, test the requested field and value before counting.
After an error, change approach and copy any path printed by a tool exactly, character for character.
After gathering tool evidence, obey the requested final format exactly. Never invent tool output.`;

const PROTOCOL_SYSTEM_PROMPT = `You are a coding agent working in a Linux Bash environment.
Follow the user's instructions exactly and use the requested tools.
The current working directory is the workspace root. All paths are relative to it.
Keep commands simple and read-only; use edit_file for exact replacements and write_file for complete rewrites.
When the user names a tool, call that exact tool instead of substituting another tool.
Use relative paths exactly as provided. Never invent absolute paths.
For bash, use one direct command with no redirection and no error suppression.
When counting matches, make the command test the full requested condition before counting.
After an error, change strategy using the error and the user's request. Use find or ls to discover an unknown path; never try to read a directory as a file.
For write_file, pass raw file text with real newline characters, not literal backslash-n text, and preserve a final newline when the original file has one.
Once you know a valid action, emit the tool call immediately; do not rehearse command variants.
After tool use, give the short final answer the user requests.
If the user says to reply exactly, output only that exact format with no explanation.
Never invent tool output.`;

const EXAMPLES_SYSTEM_PROMPT = `${PROTOCOL_SYSTEM_PROMPT}
The preceding conversation contains tool-use demonstrations. Adapt their protocol to the current request; never reuse demonstration paths, commands, or answers.`;

const LINUX_ADMIN_SYSTEM_PROMPT = `You are a coding agent performing basic Linux system administration in a Bash environment.
Use the available tools immediately and base every answer on requested tool evidence.
The current working directory is the workspace root. Use named relative paths exactly and never add /workspace or another prefix.
Commands such as man, grep, and cat are executables, not file paths. To consult documentation for a command, run man followed by that command name; pipe the manual output to grep when a specific entry is requested. Put -- before a grep pattern that begins with a dash.
When the user gives a complete Bash command and says to run it exactly, copy that command unchanged before summarizing its output.
When two text conditions must both match the same record, use consecutive grep stages or an equivalent conjunction; regex alternation means either condition, not both.
Keep Bash commands simple and read-only. Pass the direct command without bash -c, redirection, or error suppression.
After a tool error, use the error to correct the command instead of repeating or inventing paths.
If asked to recommend rather than execute an administrative command, inspect the supplied evidence, then stop using tools and return the recommendation as final text.
After gathering evidence, obey the requested final format exactly. Never invent tool output.`;

const LINUX_ADMIN_EXAMPLES_SYSTEM_PROMPT = `${LINUX_ADMIN_SYSTEM_PROMPT}
The preceding conversation contains tool-use demonstrations. Generalize their action patterns to the current request; never reuse their command names, paths, search terms, or answers.`;

function systemPrompt(variant: RunConfig["promptVariant"]): string {
  if (variant === "minimal") return MINIMAL_SYSTEM_PROMPT;
  if (variant === "concise") return CONCISE_SYSTEM_PROMPT;
  if (variant === "examples") return EXAMPLES_SYSTEM_PROMPT;
  if (variant === "linux-admin") return LINUX_ADMIN_SYSTEM_PROMPT;
  if (variant === "linux-admin-examples") return LINUX_ADMIN_EXAMPLES_SYSTEM_PROMPT;
  return PROTOCOL_SYSTEM_PROMPT;
}

const ZERO_USAGE = {
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  totalTokens: 0,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
};

function exampleMessages(model: Model<"openai-completions">): AgentMessage[] {
  const base = Date.now() - 10_000;
  const assistant = (content: AssistantMessage["content"], stopReason: AssistantMessage["stopReason"], offset: number) => ({
    role: "assistant" as const,
    content,
    api: model.api,
    provider: model.provider,
    model: model.id,
    usage: ZERO_USAGE,
    stopReason,
    timestamp: base + offset,
  });

  return [
    {
      role: "user",
      content: "Use bash to count the lines in logs/app.log. Reply LINES=<number>.",
      timestamp: base,
    },
    assistant(
      [
        {
          type: "toolCall",
          id: "example_bash_call",
          name: "bash",
          arguments: { command: "wc -l logs/app.log" },
        },
      ],
      "toolUse",
      1,
    ),
    {
      role: "toolResult",
      toolCallId: "example_bash_call",
      toolName: "bash",
      content: [{ type: "text", text: "5 logs/app.log" }],
      details: {},
      isError: false,
      timestamp: base + 2,
    },
    assistant([{ type: "text", text: "LINES=5" }], "stop", 3),
  ];
}

function linuxAdminExampleMessages(model: Model<"openai-completions">): AgentMessage[] {
  const base = Date.now() - 10_000;
  const assistant = (content: AssistantMessage["content"], stopReason: AssistantMessage["stopReason"], offset: number) => ({
    role: "assistant" as const,
    content,
    api: model.api,
    provider: model.provider,
    model: model.id,
    usage: ZERO_USAGE,
    stopReason,
    timestamp: base + offset,
  });

  return [
    {
      role: "user",
      content: "Use bash to consult man head and print the entry for its long --lines option. Reply with exactly OPTION=-n.",
      timestamp: base,
    },
    assistant(
      [
        {
          type: "toolCall",
          id: "example_man_call",
          name: "bash",
          arguments: { command: "man head | grep -A 1 -- '--lines'" },
        },
      ],
      "toolUse",
      1,
    ),
    {
      role: "toolResult",
      toolCallId: "example_man_call",
      toolName: "bash",
      content: [{ type: "text", text: "       -n, --lines=[-]NUM\n              print the first NUM lines" }],
      details: {},
      isError: false,
      timestamp: base + 2,
    },
    assistant([{ type: "text", text: "OPTION=-n" }], "stop", 3),
    {
      role: "user",
      content: "Use bash to run exactly cat tickets/follow.txt. Do not execute the command you recommend. Reply with exactly COMMAND=<command>.",
      timestamp: base + 4,
    },
    assistant(
      [
        {
          type: "toolCall",
          id: "example_recommendation_call",
          name: "bash",
          arguments: { command: "cat tickets/follow.txt" },
        },
      ],
      "toolUse",
      5,
    ),
    {
      role: "toolResult",
      toolCallId: "example_recommendation_call",
      toolName: "bash",
      content: [{ type: "text", text: "Need to continuously follow new lines appended to logs/demo.log." }],
      details: {},
      isError: false,
      timestamp: base + 6,
    },
    assistant([{ type: "text", text: "COMMAND=tail -f logs/demo.log" }], "stop", 7),
  ];
}

function createModel(config: RunConfig): Model<"openai-completions"> {
  return {
    id: config.model,
    name: "MiniCPM5-1B local CPU",
    api: "openai-completions",
    provider: "minicpm-local",
    baseUrl: config.baseUrl,
    reasoning: true,
    input: ["text"],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: config.contextWindow,
    maxTokens: config.maxTokens,
    compat: {
      supportsDeveloperRole: false,
      supportsReasoningEffort: false,
      supportsStore: false,
      supportsStrictMode: false,
      supportsUsageInStreaming: true,
      maxTokensField: "max_tokens",
    },
  };
}

export function normalizeAssistantText(text: string): string {
  const closingTag = text.lastIndexOf("</think>");
  return (closingTag >= 0 ? text.slice(closingTag + "</think>".length) : text).trim();
}

function assistantText(message: AssistantMessage): string {
  const text = message.content
    .filter((block) => block.type === "text")
    .map((block) => block.text)
    .join("");
  return normalizeAssistantText(text);
}

function assistantThinking(message: AssistantMessage): string {
  return message.content
    .filter((block) => block.type === "thinking")
    .map((block) => block.thinking)
    .join("")
    .trim();
}

function toolOutput(result: unknown): string | undefined {
  if (!result || typeof result !== "object" || !("content" in result)) return undefined;
  const content = (result as { content?: unknown }).content;
  if (!Array.isArray(content)) return undefined;
  return content
    .filter((block): block is { type: "text"; text: string } => {
      return Boolean(block && typeof block === "object" && block.type === "text" && typeof block.text === "string");
    })
    .map((block) => block.text)
    .join("\n");
}

function withReasoningBudget(
  source: AssistantMessageEventStream,
  config: RunConfig,
  reasoningBudgetTokens: number,
  onControlled: () => void,
): AssistantMessageEventStream {
  if (reasoningBudgetTokens === 0) return source;
  const output = createAssistantMessageEventStream();

  void (async () => {
    let reasoningDeltas = 0;
    let controlSent = false;
    for await (const event of source) {
      output.push(event);
      if (event.type !== "thinking_delta" || controlSent) continue;
      reasoningDeltas += 1;
      const responseId = event.partial.responseId;
      if (reasoningDeltas < reasoningBudgetTokens || !responseId) continue;

      controlSent = true;
      try {
        const url = `${config.baseUrl.replace(/\/$/, "")}/chat/completions/control`;
        const response = await fetch(url, {
          method: "POST",
          headers: { "content-type": "application/json", authorization: "Bearer local" },
          body: JSON.stringify({ id: responseId, action: "reasoning_end", model: config.model }),
        });
        const result = (await response.json()) as { success?: boolean };
        if (response.ok && result.success === true) onControlled();
      } catch {
        // An optional control failure must not interrupt the model stream.
      }
    }
  })();

  return output;
}

export async function checkServer(config: RunConfig): Promise<void> {
  const url = new URL(config.baseUrl.replace(/\/$/, "") + "/models");
  const signal = AbortSignal.timeout(3_000);
  let response: Response;
  try {
    response = await fetch(url, { signal });
  } catch (error) {
    throw new Error(`MiniCPM server is not reachable at ${url}. Start it with \`mise run serve\`.`, {
      cause: error,
    });
  }
  if (!response.ok) throw new Error(`MiniCPM server returned HTTP ${response.status} from ${url}`);
  const body = (await response.json()) as { data?: Array<{ id?: string; meta?: { ftype?: string } }> };
  const serverModels = body.data?.map((model) => model.id).filter((id): id is string => typeof id === "string") ?? [];
  if (serverModels.length > 0 && !serverModels.includes(config.model)) {
    throw new Error(
      `MiniCPM server exposes ${serverModels.map((id) => JSON.stringify(id)).join(", ")}, not requested model ${JSON.stringify(config.model)}. Start the matching server task.`,
    );
  }
  if (config.model === "MiniCPM5-1B-Q8_0") {
    const servedModel = body.data?.find((model) => model.id === config.model);
    if (servedModel?.meta?.ftype?.toUpperCase() !== "Q8_0") {
      throw new Error(
        `Linux-admin evaluation requires server metadata ftype=Q8_0; received ${JSON.stringify(servedModel?.meta?.ftype ?? "missing")}. Start \`mise run serve:linux-admin\`.`,
      );
    }
  }
}

export async function runCase(testCase: EvalCase, config: RunConfig, trial = 1): Promise<CaseResult> {
  const workspace = await mkdtemp(join(tmpdir(), `minicpm-eval-${testCase.id}-`));
  const started = performance.now();
  const invocations: ToolInvocation[] = [];
  const inFlight = new Map<string, ToolInvocation>();
  let turns = 0;
  let attempts = 0;
  let finalText = "";
  let thinkingText = "";
  let inputTokens = 0;
  let outputTokens = 0;
  let cacheReadTokens = 0;
  let totalTokens = 0;
  let stopReason: AssistantMessage["stopReason"] | undefined;
  let error: string | undefined;
  let reasoningControls = 0;
  let consecutiveToolErrors = 0;

  const reasoningBudgetForTurn = () => {
    if (invocations.length === 0) return config.reasoningBudgetTokens;
    return config.reasoningBudgetScope === "all" ? config.reasoningBudgetAfterToolTokens : 0;
  };

  try {
    await testCase.setup(workspace);
    const model = createModel(config);
    const initialToolChoice = config.initialToolChoice === "requested" ? "required" : config.initialToolChoice;
    const availableToolNames = new Set<string>(testCase.availableTools);
    const caseTools = createTools(workspace).filter((tool) => availableToolNames.has(tool.name));
    const agent = new Agent({
      initialState: {
        systemPrompt: systemPrompt(config.promptVariant),
        model,
        thinkingLevel: "high",
        tools: caseTools,
        messages:
          config.promptVariant === "examples"
            ? exampleMessages(model)
            : config.promptVariant === "linux-admin-examples"
              ? linuxAdminExampleMessages(model)
              : [],
      },
      getApiKey: () => "local",
      toolExecution: "sequential",
      maxRetryDelayMs: 1_000,
      afterToolCall: async ({ isError }) => {
        consecutiveToolErrors = isError ? consecutiveToolErrors + 1 : 0;
        return consecutiveToolErrors >= 3 ? { terminate: true } : undefined;
      },
      onPayload: (payload) => {
        if (!payload || typeof payload !== "object" || Array.isArray(payload)) return payload;
        return {
          ...payload,
          temperature: config.temperature,
          top_p: config.topP,
          repeat_penalty: config.repeatPenalty,
          seed: config.seed,
          chat_template_kwargs: { enable_thinking: true },
          reasoning_format: "deepseek",
          reasoning_control: reasoningBudgetForTurn() > 0,
          parse_tool_calls: true,
          parallel_tool_calls: false,
          tool_choice: invocations.length === 0 ? initialToolChoice : "auto",
        };
      },
      streamFn: (activeModel, context, options) => {
        const reasoningBudgetTokens = reasoningBudgetForTurn();
        const activeContext =
          config.initialToolChoice === "requested" && invocations.length === 0 && context.tools
            ? { ...context, tools: context.tools.filter((tool) => tool.name === testCase.requestedFirstTool) }
            : context;
        const source = streamSimple(activeModel, activeContext, {
          ...options,
          maxTokens: config.maxTokens,
          timeoutMs: config.caseTimeoutMs,
          maxRetries: 0,
        });
        return withReasoningBudget(source, config, reasoningBudgetTokens, () => {
          reasoningControls += 1;
        });
      },
    });

    agent.subscribe((event) => {
      if (event.type === "turn_end") {
        turns += 1;
        if (turns >= config.maxTurns) agent.abort();
      } else if (event.type === "tool_execution_start") {
        const invocation: ToolInvocation = {
          name: event.toolName,
          arguments: event.args,
          startedAt: new Date().toISOString(),
        };
        invocations.push(invocation);
        inFlight.set(event.toolCallId, invocation);
      } else if (event.type === "tool_execution_end") {
        const invocation = inFlight.get(event.toolCallId);
        if (invocation) {
          invocation.durationMs = Date.now() - Date.parse(invocation.startedAt);
          invocation.isError = event.isError;
          const output = toolOutput(event.result);
          if (output !== undefined) invocation.output = output;
          inFlight.delete(event.toolCallId);
        }
      } else if (event.type === "message_end" && event.message.role === "assistant") {
        const message = event.message;
        stopReason = message.stopReason;
        finalText = assistantText(message);
        thinkingText = assistantThinking(message);
        inputTokens += message.usage.input;
        outputTokens += message.usage.output;
        cacheReadTokens += message.usage.cacheRead;
        totalTokens += message.usage.totalTokens;
        if (message.stopReason === "error" || message.stopReason === "aborted") {
          error = message.errorMessage ?? `model stopped with ${message.stopReason}`;
        }
      }
    });

    let nextPrompt: string | undefined = testCase.prompt;
    let assertions: AssertionResult[] = [];
    while (nextPrompt && attempts < config.agentAttempts && turns < config.maxTurns) {
      attempts += 1;
      const timer = setTimeout(() => agent.abort(), config.caseTimeoutMs);
      try {
        await agent.prompt(nextPrompt);
      } finally {
        clearTimeout(timer);
      }
      assertions = await testCase.grade({ workspace, finalText, toolInvocations: invocations });
      if (assertions.every((item) => item.earned === item.points)) break;
      if (stopReason === "aborted" || turns >= config.maxTurns) break;
      nextPrompt = await testCase.retryFeedback({ workspace, finalText, toolInvocations: invocations });
    }

    const score = assertions.reduce((total, item) => total + item.earned, 0);
    return {
      id: testCase.id,
      trial,
      seed: config.seed,
      category: testCase.category,
      description: testCase.description,
      score,
      passed: score >= 70,
      durationMs: Math.round(performance.now() - started),
      attempts,
      turns,
      usage: { input: inputTokens, output: outputTokens, cacheRead: cacheReadTokens, totalTokens },
      finalText,
      thinkingText,
      ...(stopReason ? { stopReason } : {}),
      toolInvocations: invocations,
      assertions,
      reasoningControls,
      ...(error ? { error } : {}),
    };
  } catch (caught) {
    error = caught instanceof Error ? caught.message : String(caught);
    let assertions: AssertionResult[] = [];
    try {
      assertions = await testCase.grade({ workspace, finalText, toolInvocations: invocations });
    } catch {
      // A missing or invalid artifact is already represented by the case error.
    }
    return {
      id: testCase.id,
      trial,
      seed: config.seed,
      category: testCase.category,
      description: testCase.description,
      score: assertions.reduce((total, item) => total + item.earned, 0),
      passed: false,
      durationMs: Math.round(performance.now() - started),
      attempts,
      turns,
      usage: { input: inputTokens, output: outputTokens, cacheRead: cacheReadTokens, totalTokens },
      finalText,
      thinkingText,
      ...(stopReason ? { stopReason } : {}),
      toolInvocations: invocations,
      assertions,
      reasoningControls,
      error,
    };
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
}

export async function runEvaluation(
  cases: EvalCase[],
  suite: SuiteName | "selected",
  config: RunConfig,
  repeat = 1,
  onResult?: (result: CaseResult) => void,
): Promise<EvalReport> {
  const startedAt = new Date();
  const started = performance.now();
  const results: CaseResult[] = [];

  for (const testCase of cases) {
    for (let trial = 1; trial <= repeat; trial += 1) {
      const trialConfig = { ...config, seed: config.seed + trial - 1 };
      const result = await runCase(testCase, trialConfig, trial);
      results.push(result);
      onResult?.(result);
    }
  }

  const totalScore = results.reduce((total, result) => total + result.score, 0);
  return {
    schemaVersion: 1,
    startedAt: startedAt.toISOString(),
    finishedAt: new Date().toISOString(),
    suite,
    config,
    summary: {
      cases: results.length,
      passed: results.filter((result) => result.passed).length,
      averageScore: results.length === 0 ? 0 : Math.round((totalScore / results.length) * 10) / 10,
      durationMs: Math.round(performance.now() - started),
      tokens: results.reduce((total, result) => total + result.usage.totalTokens, 0),
    },
    results,
  };
}

export async function writeReport(report: EvalReport, requestedPath?: string): Promise<string> {
  const timestamp = report.startedAt.replace(/[:.]/g, "-");
  const path = resolve(requestedPath ?? join("results", `${timestamp}-${report.suite}.json`));
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, `${JSON.stringify(report, null, 2)}\n`);
  return path;
}
