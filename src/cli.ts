#!/usr/bin/env bun
import { evalCases } from "./cases";
import { loadRunConfig, parseCliArgs } from "./config";
import { checkServer, runEvaluation, writeReport } from "./runner";

function printCases() {
  console.log("Available cases:\n");
  for (const testCase of evalCases) {
    console.log(`  ${testCase.id.padEnd(24)} ${testCase.category.padEnd(20)} ${testCase.description}`);
  }
}

async function main() {
  const options = parseCliArgs(process.argv.slice(2));
  if (options.list) {
    printCases();
    return;
  }

  const config = loadRunConfig();
  const selected = options.caseIds.length
    ? options.caseIds.map((id) => {
        const testCase = evalCases.find((candidate) => candidate.id === id);
        if (!testCase) throw new Error(`Unknown case ${JSON.stringify(id)}; use --list to see valid ids`);
        return testCase;
      })
    : evalCases.filter((testCase) => testCase.suites.includes(options.suite));
  const suite = options.caseIds.length ? "selected" : options.suite;
  const requiresQ8 = selected.some((testCase) => testCase.suites.includes("linux-admin"));
  if (requiresQ8 && config.model !== "MiniCPM5-1B-Q8_0") {
    throw new Error(
      `Linux-admin cases are Q8-only; received model ${JSON.stringify(config.model)}. Start \`mise run serve:linux-admin\` and run \`mise run eval:linux-admin\`.`,
    );
  }

  console.log(
    `MiniCPM agent evaluation: ${selected.length} case(s) x ${options.repeat} trial(s), model=${config.model}, prompt=${config.promptVariant}, firstTool=${config.initialToolChoice}, attempts=${config.agentAttempts}, thinking=on, reasoningBudget=${config.reasoningBudgetTokens || "unlimited"}->${config.reasoningBudgetAfterToolTokens || "unlimited"}/${config.reasoningBudgetScope}, context=${config.contextWindow}, maxTokens=${config.maxTokens}, temperature=${config.temperature}, topP=${config.topP}, repeatPenalty=${config.repeatPenalty}`,
  );
  await checkServer(config);

  const report = await runEvaluation(selected, suite, config, options.repeat, (result) => {
    const status = result.passed ? "PASS" : "FAIL";
    console.log(`${status} ${result.id} trial=${result.trial} seed=${result.seed}: ${result.score}/100, ${result.turns} turn(s), ${(result.durationMs / 1000).toFixed(1)}s`);
    if (result.error) console.log(`     error: ${result.error}`);
  });
  const outputPath = await writeReport(report, options.output);

  console.log(
    `\nSummary: ${report.summary.passed}/${report.summary.cases} passed, average ${report.summary.averageScore}/100, ${(report.summary.durationMs / 1000).toFixed(1)}s`,
  );
  console.log(`Report: ${outputPath}`);
  if (report.summary.passed !== report.summary.cases) process.exitCode = 1;
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
