# crew

The crew's own pieces live here: agents, skills and hooks, moved in from the private repo one at a time (RFC 4, `docs/inventory.md`). **This folder is empty until pieces move in.** `npm run crew-check` passes on it, and each piece that moves in must pass too.

    crew/
      agents/<name>.md          one agent per file
      skills/<name>/SKILL.md    one skill per folder
      hooks/<name>.sh           one hook script per file

## What `npm run crew-check` enforces

Layer 1 of the crew tests (#53). It reads files; it never runs a piece, a hook or a shell block, and calls no model. It also runs inside `npm test`, so CI runs it.

| Rule | Applies to | Fails when |
|---|---|---|
| `front-matter` | agents, skills | the file has no `---` block at the top |
| `tools` | agents | `tools:` is missing or empty |
| `model` | agents | `model:` is missing, or not `haiku`, `sonnet` or `opus` |
| `access` | agents | `access:` is present and not `read` or `write` |
| `read-only-writes` | agents | `access: read` and `tools:` lists `Write`, `Edit`, `MultiEdit`, `NotebookEdit` or `Bash` |
| `disable-model-invocation` | agents, skills | the text holds `git push`, `gh pr create`, `gh pr merge`, `gh pr comment`, `gh issue comment`, `gh release`, any `gh api`, `npm run ask` or "ask wrapper", and front matter lacks `disable-model-invocation: true` |
| `link` | agents, skills | a relative markdown link (not web, not `#anchor`, not absolute) points at a file that is not there; links inside code are skipped |
| `shell` | agents, skills, hooks | a fenced `sh`, `bash` or `shell` block, or a `hooks/*.sh` file, fails `bash -n` |

### The read-only marker

`access: read` in an agent's front matter says the agent never changes anything. It is a promise the checker holds the tool list to. Bash counts as a write tool because a shell can write; a read-only agent that needs `git diff` gets the diff handed to it, or leaves `access` out and is reviewed as a writer. `access: write` and no `access` make no promise and are not checked further. The rule is deliberately about the declared tool list, not about what a prompt asks for.

Any `gh api` counts, whatever its flags or line breaks: telling a read from a write by regex missed continuation lines and a GET later on the line, and a piece that calls the API is reviewed and marked anyway. The publishing rule matches the text, so a piece that only says "never `git push`" is flagged too. Set `disable-model-invocation: true` on it anyway: a piece that talks about publishing is one a model should not start on its own.

## Fixtures

`src/crew/fixtures/crew/<case>/` are small made-up crew folders, `good` and one per rule. Add a fixture for every real failure (#53, "every real failure becomes a fixture").

## Layer 3, seeded evals

Checked 2026-12-14 with `claude plugin eval --help` (Claude Code 2.1.334); no case was run, so nothing was spent. The command loads a plugin and runs `evals/**/case.yaml` (or `prompt.md` plus `graders/*.md`) against it, several runs per case, scores them with free and model-judged graders, and exits 1 when a case falls below `--threshold`. It also has `--runs`, `--max-cost-usd`, `--tag` and `--case` filters, and an optional scaffold script per case.

It covers the runner and the pass-on-a-threshold part of layer 3. It does not cover what the plan asks of every model call (step 4): each run is a full `claude` child on the owner's own credential, so it does not go through the `ask` wrapper, and the wrapper's tags, caps, per-lane tool list, `STOP` and cost log do not apply. It wants the crew packaged as a plugin with a manifest, it publishes an HTML report to claude.ai unless `--no-publish` is given, and its LLM grader is a model call outside our caps. Decision: layer 3 waits for the `ask` wrapper (#33). Then either seeded cases run through `ask` with our own small runner, or `claude plugin eval` is used with `--no-publish`, a `--max-cost-usd` and the wrapper's rules written into the plugin; decide that with the first real case.
