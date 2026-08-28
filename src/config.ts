import type { InitialToolChoice, PromptVariant, ReasoningBudgetScope, RunConfig, SuiteName } from "./types";

export interface CliOptions {
  suite: SuiteName;
  caseIds: string[];
  repeat: number;
  list: boolean;
  output?: string;
}

function positiveInteger(value: string | undefined, fallback: number, name: string): number {
  if (value === undefined) return fallback;
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) {
    throw new Error(`${name} must be a positive integer, received ${JSON.stringify(value)}`);
  }
  return parsed;
}

function probability(value: string | undefined, fallback: number, name: string): number {
  if (value === undefined) return fallback;
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 0 || parsed > 1) {
    throw new Error(`${name} must be a number between 0 and 1, received ${JSON.stringify(value)}`);
  }
  return parsed;
}

function boundedNumber(value: string | undefined, fallback: number, name: string, minimum: number, maximum: number): number {
  if (value === undefined) return fallback;
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < minimum || parsed > maximum) {
    throw new Error(`${name} must be between ${minimum} and ${maximum}, received ${JSON.stringify(value)}`);
  }
  return parsed;
}

function integer(value: string | undefined, fallback: number, name: string): number {
  if (value === undefined) return fallback;
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed)) {
    throw new Error(`${name} must be an integer, received ${JSON.stringify(value)}`);
  }
  return parsed;
}

function nonnegativeInteger(value: string | undefined, fallback: number, name: string): number {
  const parsed = integer(value, fallback, name);
  if (parsed < 0) throw new Error(`${name} must be a nonnegative integer, received ${JSON.stringify(value)}`);
  return parsed;
}

function promptVariant(value: string | undefined): PromptVariant {
  const variant = value ?? "protocol";
  if (
    variant !== "minimal" &&
    variant !== "concise" &&
    variant !== "protocol" &&
    variant !== "examples" &&
    variant !== "linux-admin" &&
    variant !== "linux-admin-examples"
  ) {
    throw new Error(
      `MINICPM_PROMPT_VARIANT must be minimal, concise, protocol, examples, linux-admin, or linux-admin-examples; received ${JSON.stringify(value)}`,
    );
  }
  return variant;
}

function initialToolChoice(value: string | undefined): InitialToolChoice {
  const choice = value ?? "auto";
  if (choice !== "auto" && choice !== "required" && choice !== "requested") {
    throw new Error(`MINICPM_INITIAL_TOOL_CHOICE must be auto, required, or requested; received ${JSON.stringify(value)}`);
  }
  return choice;
}

function reasoningBudgetScope(value: string | undefined): ReasoningBudgetScope {
  const scope = value ?? "all";
  if (scope !== "initial" && scope !== "all") {
    throw new Error(`MINICPM_REASONING_BUDGET_SCOPE must be initial or all; received ${JSON.stringify(value)}`);
  }
  return scope;
}

export function loadRunConfig(env: Record<string, string | undefined> = process.env): RunConfig {
  const reasoningBudgetTokens = nonnegativeInteger(
    env.MINICPM_REASONING_BUDGET,
    0,
    "MINICPM_REASONING_BUDGET",
  );
  const reasoningBudgetScopeValue = reasoningBudgetScope(env.MINICPM_REASONING_BUDGET_SCOPE);
  const reasoningBudgetAfterToolTokens = nonnegativeInteger(
    env.MINICPM_REASONING_BUDGET_AFTER_TOOL,
    reasoningBudgetScopeValue === "all" ? reasoningBudgetTokens : 0,
    "MINICPM_REASONING_BUDGET_AFTER_TOOL",
  );
  return {
    baseUrl: env.MINICPM_BASE_URL ?? "http://127.0.0.1:8080/v1",
    model: env.MINICPM_MODEL ?? "MiniCPM5-1B",
    contextWindow: positiveInteger(env.MINICPM_CONTEXT, 4096, "MINICPM_CONTEXT"),
    maxTokens: positiveInteger(env.MINICPM_MAX_TOKENS, 2048, "MINICPM_MAX_TOKENS"),
    reasoningBudgetTokens,
    reasoningBudgetAfterToolTokens,
    reasoningBudgetScope: reasoningBudgetScopeValue,
    agentAttempts: positiveInteger(env.MINICPM_AGENT_ATTEMPTS, 3, "MINICPM_AGENT_ATTEMPTS"),
    maxTurns: positiveInteger(env.MINICPM_MAX_TURNS, 8, "MINICPM_MAX_TURNS"),
    caseTimeoutMs: positiveInteger(env.MINICPM_CASE_TIMEOUT_MS, 600_000, "MINICPM_CASE_TIMEOUT_MS"),
    temperature: probability(env.MINICPM_TEMPERATURE, 0.9, "MINICPM_TEMPERATURE"),
    topP: probability(env.MINICPM_TOP_P, 0.95, "MINICPM_TOP_P"),
    repeatPenalty: boundedNumber(env.MINICPM_REPEAT_PENALTY, 1, "MINICPM_REPEAT_PENALTY", 0.5, 2),
    thinking: true,
    seed: integer(env.MINICPM_SEED, 42, "MINICPM_SEED"),
    promptVariant: promptVariant(env.MINICPM_PROMPT_VARIANT),
    initialToolChoice: initialToolChoice(env.MINICPM_INITIAL_TOOL_CHOICE),
  };
}

export function parseCliArgs(args: string[]): CliOptions {
  const options: CliOptions = { suite: "smoke", caseIds: [], repeat: 1, list: false };

  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === "--list") {
      options.list = true;
    } else if (arg === "--suite") {
      const value = args[++index];
      if (value !== "smoke" && value !== "full" && value !== "linux-admin") {
        throw new Error(`--suite must be smoke, full, or linux-admin; received ${JSON.stringify(value)}`);
      }
      options.suite = value;
    } else if (arg === "--case") {
      const value = args[++index];
      if (!value) throw new Error("--case requires a case id");
      options.caseIds.push(value);
    } else if (arg === "--repeat") {
      const value = args[++index];
      options.repeat = positiveInteger(value, 1, "--repeat");
    } else if (arg === "--output") {
      const value = args[++index];
      if (!value) throw new Error("--output requires a path");
      options.output = value;
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  return options;
}
