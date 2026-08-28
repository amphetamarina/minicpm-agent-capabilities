# Basic Linux-admin Q8 evaluation — 2026-08-28

## Scope

The `linux-admin` suite is a larger, CPU-safe evaluation of basic Linux agent behavior. It contains 18 sequential cases:

- 3 local manual-page lookups using `man` and filtered output
- 6 grep/search tasks over authentication logs, configuration, recursive logs, severities, and passwd-style records
- 4 exact-`cat` tasks that summarize or compare short system-administration fixtures
- 5 ticket-driven command recommendations for filesystems, memory, systemd status/logs, and listening TCP sockets

Each case gets a fresh temporary workspace. Fixtures are deterministic, paths are relative, Bash is restricted to a read-only allowlist, tool output is capped at 4 KiB, and each command has a five-second timeout. Cases run one at a time.

The suite is Q8-only. The dedicated server task fixes the model file to `MiniCPM5-1B-Q8_0.gguf`, advertises the `MiniCPM5-1B-Q8_0` alias, and the client requires both that alias and server metadata reporting `ftype=Q8_0`.

## Measured configuration

- MiniCPM5-1B Q8_0
- patched llama.cpp build `cb300598d5f90189cb69d2702f4930aaf99d32a2`
- 8,192-token context, one server slot
- 4 CPU inference threads at nice level 10
- thinking enabled on every turn
- 384 maximum generated tokens per turn
- reasoning boundary after 64 initial tokens and 48 post-tool tokens
- temperature 0.8, top-p 0.95, repeat penalty 1.05
- `linux-admin` system prompt with no demonstrations
- requested first tool, 2 verifier-guided attempts, nominal 6-turn cap
- seed 42

Server RSS was about 1.39 GiB after loading and about 2.39 GiB with a nearly full 8K slot. The full run used 75,149 model tokens and took 674.9 seconds (11 minutes 15 seconds).

## Result

| Capability group | Passed | Average score |
| --- | ---: | ---: |
| Manual lookup | 2/3 | 86.7 |
| Grep/search and aggregation | 0/6 | 3.3 |
| `cat` interpretation | 3/4 | 85.0 |
| Common-command selection | 0/5 | 40.0 |
| **Overall** | **5/18** | **45.6** |

Passing cases:

- `man-find-ignore-case`
- `man-du-summarize`
- `cat-os-release-summary`
- `cat-fstab-read-only`
- `cat-dns-outlier`

The 40-point command-selection scores mean the model successfully read the ticket with `cat` but did not return the correct command. The failed service summary likewise read the correct file but returned `Service: ...` prose instead of the exact requested assignment format.

The report is generated at `results/linux-admin-q8-final-iteration.json` and intentionally ignored by Git. Run the suite locally to reproduce a report.

## Prompt and parameter iterations

The selected settings were chosen from targeted comparisons before the full sweep:

| Iteration | Representative outcome |
| --- | --- |
| Generic `protocol`, 64→96 reasoning | Open-ended `man grep` passed, but `man find` reached 12 turns and took 244.7 seconds without completing |
| Admin prompt, no examples, 64→96 | Exact `man find` passed but took 141.0 seconds; exact `cat` passed; filesystem recommendation failed |
| Admin prompt, no examples, 64→48 | Exact `man find` passed in 18.6 seconds and exact `cat` remained 100/100; recommendation still failed |
| Admin prompt plus out-of-suite examples, 64→48 | Manual lookup passed in 19.7 seconds, but the model transferred `COMMAND=` formatting into a grep task and still failed recommendation selection |

The no-example admin prompt with the shorter post-tool reasoning boundary was selected. It retained thinking, preserved successful evidence interpretation, and sharply reduced post-tool wandering. The example variant remains available for controlled comparisons as `MINICPM_PROMPT_VARIANT=linux-admin-examples`, but is not the default for this suite.

## Tool/parser findings

Two harness improvements came directly from the diagnostic runs:

1. MiniCPM sometimes leaked trailing `</param></function>` XML, optionally preceded by `]`, into an otherwise usable Bash argument. The Bash tool now strips only that exact trailing parser artifact and preserves the raw substantive command. Multiline commands, embedded XML, redirection, and unsafe paths remain blocked.
2. A failed `cat` or `awk` upstream of a successful `wc` initially looked like a successful pipeline. The executor now treats clear upstream file-access errors on stderr as tool failures, allowing workspace-aware recovery feedback without enabling global `pipefail` and its `man | grep -m` SIGPIPE false positives.

These changes improved feedback quality but did not fix incorrect command semantics. The final grep failures still included wrong absolute paths, regex alternation for conjunction, invalid character classes, shell loops outside the allowlist, and failure to reuse paths explicitly printed by error feedback.

## Interpretation

At Q8 on this CPU, MiniCPM5-1B can reliably execute a supplied Bash command and interpret short, structured file output. It is substantially less reliable at synthesizing basic multi-stage grep pipelines, correcting semantic shell errors, obeying relative-path feedback, selecting canonical Linux administration commands, and stopping tool use when asked only to recommend a command.

This is a single-seed larger baseline, not a consistency claim. Repeating all 18 cases three times would take roughly half an hour at the measured rate; targeted `--case ... --repeat 3` runs are preferable when investigating a specific capability.
