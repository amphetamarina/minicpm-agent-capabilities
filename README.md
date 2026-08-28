# MiniCPM5-1B agent capability checks

This repository evaluates [MiniCPM5-1B](https://huggingface.co/openbmb/MiniCPM5-1B-GGUF) as a small CPU coding agent using Bun, TypeScript, and [`@mariozechner/pi-agent-core`](https://github.com/badlogic/pi-mono/tree/main/packages/agent). Each case runs in a fresh temporary workspace, executes real restricted tools, preserves multi-turn tool feedback, and uses a deterministic rubric rather than an LLM judge.

The measured stable configuration is Q8 at an 8,192-token context with thinking enabled. A small llama.cpp compatibility patch makes OpenAI `tool_choice: "required"` actually require MiniCPM XML immediately after thinking. With that setup, the core two-case suite passed 6/6 trials across three seeds.

The repository also includes an 18-case, Q8-only basic Linux-admin suite. Its first measured sweep passed 5/18 with a 45.6 average score: manual lookup and direct `cat` interpretation were strongest, while synthesized grep pipelines and common-command selection were unreliable. See [the measured Linux-admin run](docs/linux-admin-2026-08-28.md).

## Evaluations

| Case | Capability | Smoke | Full |
| --- | --- | :---: | :---: |
| `bash-line-count` | Execute a requested Bash command and use its output | yes | yes |
| `read-config` | Read a structured file and extract a value | yes | yes |
| `bash-sum` | Synthesize a shell pipeline over tabular data |  | yes |
| `multi-tool-ready-count` | Sequence file inspection and Bash |  | yes |
| `edit-config` | Read and perform an exact file edit |  | yes |
| `bash-error-recovery` | Observe an error, discover a path, and retry |  | yes |

The smoke suite isolates basic tool invocation from autonomous shell-program synthesis. The full suite is intentionally a stretch suite: the 1B model remains stochastic and does not pass every full case consistently. In targeted three-seed repeats, exact editing passed 2/3 and error recovery passed 1/3, so neither is promoted into the stable core tier.

The separate `linux-admin` suite adds 18 cases across four capability groups:

| Group | Cases | Examples |
| --- | ---: | --- |
| Local manual lookup | 3 | `man grep`, `man find`, `man du` with filtered evidence |
| Grep/search | 6 | auth failure count, active directives, recursive logs, severity aggregation |
| `cat` interpretation | 4 | os-release, fstab, service status, resolver comparison |
| Command selection | 5 | `df`, `free`, `systemctl`, `journalctl`, and `ss` scenarios |

## Quick start

Install the pinned tools and project dependencies:

```bash
mise install
mise run setup
mise run check
```

Start the recommended patched Q8 CPU server in one terminal:

```bash
mise run serve:patched
```

The first run downloads and SHA-256 verifies the 1.1 GB Q8 GGUF and builds only `llama-server` with two low-priority compiler jobs. Generated sources and binaries stay under `.cache/`; models stay under `models/`.

In another terminal, run the stable core check:

```bash
mise run eval:smoke:repeat
```

Run the six-case stretch suite only when several minutes of CPU time are acceptable:

```bash
mise run eval
```

Run the larger Linux-admin suite with the fixed Q8 environment in two terminals:

```bash
mise run serve:linux-admin
```

```bash
mise run eval:linux-admin
```

The measured 18-case run took about 11 minutes on a Ryzen 5 7430U. It is sequential and exits nonzero when any case fails, after writing the JSON report. Use targeted repeats instead of repeating the entire suite when possible:

```bash
mise run eval:linux-admin -- --case cat-fstab-read-only --repeat 3
```

Reports are written under `results/`. A failed case exits non-zero after writing its report. The server binds only to `127.0.0.1`.

The unpatched Q4 baseline remains available:

```bash
mise run serve
```

## Recommended settings

`mise.toml` supplies the measured client defaults:

- Q8 model and 8,192-token server context
- four low-priority CPU inference threads, one server slot
- thinking always enabled
- 512 maximum output tokens per model turn
- live thinking boundary after 64 initial reasoning tokens and 96 post-tool reasoning tokens
- temperature 0.8, top-p 0.95, repeat penalty 1.05
- detailed `protocol` system prompt with no evaluation language and no demonstrations
- task-scoped tools and requested-first-tool routing
- up to three verifier-guided agent attempts and 12 total turns
- sequential cases, five-second Bash timeout, read-only command allowlist

The Linux-admin task keeps the Q8/8K/four-thread server but uses a smaller 384-token per-turn cap, a 64→48 thinking boundary, two verifier-guided attempts, six nominal turns, and the no-example `linux-admin` prompt. `linux-admin-examples` remains available for prompt comparisons; it was faster in a representative sample but showed harmful formatting transfer and was not selected.

MiniCPM's published Think recommendation is temperature 0.9/top-p 0.95. In this harness, 0.8 plus a small repeat penalty was more reliable. Unlimited, 1,024-token, and 2,048-token thinking/generation trials frequently looped or exhausted the output allowance before a tool call. Thinking is never disabled; the live boundary asks llama.cpp to end the thinking segment and proceed to an action.

## Resource measurements

| Model/context | Server RSS | Observed generation | Result |
| --- | ---: | ---: | --- |
| Q4_K_M / 4K | about 1.2 GiB | about 24 tok/s | smallest, weakest tool reliability |
| Q8_0 / 8K | about 1.43 GiB | about 14–16 tok/s | recommended |
| Q8_0 / 16K | about 1.59 GiB | about 15 tok/s | fits, but no accuracy gain |
| F16 / 8K | about 2.46 GiB | about 8.4 tok/s | slower and no observed quality gain |

This host had roughly 8.9 GiB available RAM during the 16K check, so both 8K and 16K fit safely. The short prompts never approached 8K; the 16K smoke check passed only 1/2 versus 6/6 repeated trials at 8K. More context is therefore possible but not recommended here.

Override a setting explicitly when experimenting:

```bash
MINICPM_THREADS=2 mise run serve:patched
MINICPM_CONTEXT=16384 mise run serve:patched
MINICPM_PROMPT_VARIANT=minimal mise run eval:smoke
MINICPM_REASONING_BUDGET=96 mise run eval:smoke
```

## Why the llama.cpp patch exists

pi-agent does not parse MiniCPM XML; it consumes standard OpenAI `tool_calls` returned by the server. The official [MiniCPM5 XML parser](https://github.com/OpenBMB/MiniCPM/blob/main/tool_parsers/minicpm5xml_tool_parser.py) preserves special tool tokens and normalizes common tokenizer artifacts. llama.cpp's MiniCPM parser correctly handles well-formed XML, but its current required-tool grammar permits arbitrary assistant content before the mandatory `<function>` block. MiniCPM can therefore consume `max_tokens` with prose and never reach the tool call even when `tool_choice` is `required`.

Longer Linux-admin diagnostics also exposed occasional closing XML fragments inside the parsed Bash parameter. The harness narrowly removes only a trailing `</param></function>` artifact (with the observed optional `]`) before safety validation; embedded or multiline malformed XML stays blocked and is scored as a tool error.

[`patches/llama-minicpm-required-tool.patch`](patches/llama-minicpm-required-tool.patch) removes that prose prefix only for required calls. Automatic tool choice is unchanged. The patch improved a three-seed Bash synthesis check from 1/3 on stock llama.cpp to 2/3 before other model errors became the limiting factor. It does not repair semantically wrong commands or malformed nested XML after repeated failures.

llama.cpp also accepts only the string forms `auto`, `none`, and `required`; a named OpenAI tool-choice object is ignored. The harness works around that server limitation by exposing only the requested first tool and sending the string `required`. Subsequent turns restore the task-relevant tool set and allow autonomous retries.

See [tuning and parser findings](docs/tuning-2026-08-27.md) and the [original Q4 baseline](docs/baseline-2026-08-27.md) for the measured iterations.

## Project layout

- `src/cases.ts`: fixtures, retry feedback, and deterministic rubrics
- `src/tools.ts`: restricted Bash and workspace-jailed file/edit tools
- `src/runner.ts`: pi-agent loop, thinking control, retries, and report capture
- `src/cli.ts`: suite and case selection
- `patches/`: reproducible llama.cpp compatibility patch
- `test/`: model-free type and policy checks
- `mise.toml`: pinned toolchain, model downloads, servers, and eval tasks

The Bash allowlist is a safety layer for this narrow evaluation, not a hostile-code sandbox. Stop the server with Ctrl-C when finished.
