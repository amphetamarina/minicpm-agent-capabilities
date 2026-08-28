export type SuiteName = "smoke" | "full" | "linux-admin";
export type PromptVariant = "minimal" | "concise" | "protocol" | "examples" | "linux-admin" | "linux-admin-examples";
export type InitialToolChoice = "auto" | "required" | "requested";
export type ReasoningBudgetScope = "initial" | "all";

export interface ToolInvocation {
  name: string;
  arguments: unknown;
  startedAt: string;
  durationMs?: number;
  isError?: boolean;
  output?: string;
}

export interface GradeContext {
  workspace: string;
  finalText: string;
  toolInvocations: ToolInvocation[];
}

export interface AssertionResult {
  name: string;
  points: number;
  earned: number;
  detail: string;
}

export interface EvalCase {
  id: string;
  category: string;
  description: string;
  suites: SuiteName[];
  prompt: string;
  requestedFirstTool: "bash" | "read_file" | "write_file";
  availableTools: Array<"bash" | "read_file" | "edit_file" | "write_file">;
  setup: (workspace: string) => Promise<void>;
  grade: (context: GradeContext) => Promise<AssertionResult[]>;
  retryFeedback: (context: GradeContext) => Promise<string | undefined>;
}

export interface CaseResult {
  id: string;
  trial: number;
  seed: number;
  category: string;
  description: string;
  score: number;
  passed: boolean;
  durationMs: number;
  attempts: number;
  turns: number;
  usage: {
    input: number;
    output: number;
    cacheRead: number;
    totalTokens: number;
  };
  finalText: string;
  thinkingText: string;
  stopReason?: "stop" | "length" | "toolUse" | "error" | "aborted";
  toolInvocations: ToolInvocation[];
  assertions: AssertionResult[];
  reasoningControls: number;
  error?: string;
}

export interface RunConfig {
  baseUrl: string;
  model: string;
  contextWindow: number;
  maxTokens: number;
  reasoningBudgetTokens: number;
  reasoningBudgetAfterToolTokens: number;
  reasoningBudgetScope: ReasoningBudgetScope;
  agentAttempts: number;
  maxTurns: number;
  caseTimeoutMs: number;
  temperature: number;
  topP: number;
  repeatPenalty: number;
  thinking: true;
  seed: number;
  promptVariant: PromptVariant;
  initialToolChoice: InitialToolChoice;
}

export interface EvalReport {
  schemaVersion: 1;
  startedAt: string;
  finishedAt: string;
  suite: SuiteName | "selected";
  config: RunConfig;
  summary: {
    cases: number;
    passed: number;
    averageScore: number;
    durationMs: number;
    tokens: number;
  };
  results: CaseResult[];
}
