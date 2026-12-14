# crew

The crew's own pieces live here: agents, skills and hooks, moved in from the private repo one at a time (RFC 4, `docs/inventory.md`). `npm run crew-check` passes on it, and each piece that moves in must pass too.

## What is here now

Three read-only reviewers, the first slice of step 11 (brought forward 2026-12-14): `agents/spec-compliance.md`, `agents/a11y-audit.md` and `agents/perf-check.md`. Each is a narrow haiku checker at low effort with the tools `Read, Glob, Grep, Bash`. Nothing else has moved: no skill, no hook, no other agent.

They list `Bash`, so they do **not** carry `access: read`: the checker holds a read-only agent to a tool list with no shell (see below), and these use `gh pr diff` to read. Their text names `gh pr comment`, so each carries `publishes: reviewed`, the checker's record that the owner read what the agent publishes. It is a record and not a guard: `disable-model-invocation` is a skills field that Claude Code ignores on an agent, so the main model can still start these agents on its own and nothing stops it. What limits them is the instructions (a PR comment only when asked, else a file) and the permission prompts on `gh pr comment`. Behaviour is the same as the private copies: same model, effort, tools and instructions; what changed is only the scrub (the decision row of 2026-12-14 in `docs/plan.md`).

    crew/
      agents/<name>.md          one agent per file
      skills/<name>/SKILL.md    one skill per folder
      hooks/<name>.sh           one hook script per file

## Installing the pieces: `npm run crew -- link`

Claude Code loads agents from `~/.claude/agents`. The link command puts a symlink there for each file in `crew/agents`, so the crew's copy is the one that loads and an edit here is live. It only prints unless told to apply. Run it from the main checkout of this repo, never from a worktree under `.claude/worktrees/`: the links point at the crew files in the checkout that runs it, so a worktree's links dangle when it is removed. From a linked worktree the command refuses (print mode says so first, `--apply` changes nothing), and a target inside either the worktree or the main checkout is refused as inside this repo.

    npm run crew -- link                     print the plan for ~/.claude/agents
    npm run crew -- link --target <dir>      another folder
    npm run crew -- link --apply             do it

For each piece the plan says one of:

| State of `<target>/<name>.md` | Plan | `--apply` |
|---|---|---|
| absent | create the symlink to the absolute crew file | creates it |
| already that link | already linked | nothing |
| a regular file with the same content | replace: keep it as `<name>.md.pre-crew` in the same folder, then link | does that |
| a regular file with other content | refused, with the count of lines only in each side (never the lines) | leaves it |
| a link to somewhere else, a folder, or a `.pre-crew` file already in the way | refused | leaves it |

If the target is itself a link (`~/.claude/agents` is one on the owner's machine), the command prints the resolved real folder first and acts there. With `--apply` it prints the plan (that line included) before it changes anything, then reports each step as `done: ...`. A step that throws (a read-only folder, say) stops the run, names the step, lists what was done before it and what was not tried, and exits 1. A target inside this repo, a missing folder and a file are refused whole. Exit 0 when every piece is linked or linkable, 1 on any refusal, 2 on a usage error. Hooks and skills will join with the same shape when they move in.

### Swapping the private copies (owner's step)

The private repo keeps its copies until the owner swaps them; the link command is run by the owner because the real target lives in the private repo.

1. Run `npm run crew -- link` and read the plan. The private copies were scrubbed on the way in, so they differ from the crew copies and the plan refuses each one with a line count. That is expected: the command never overwrites a file whose content differs.
2. In the target folder, rename each private copy to `<name>.md.pre-crew` by hand (the same backup name `--apply` uses). Run the plan again: each piece now reads "create". A `.pre-crew` file is not an agent, so `claude` does not load it.
3. Run `npm run crew -- link --apply`.
4. Check that `claude` still lists `spec-compliance`, `a11y-audit` and `perf-check` (`claude agents`, or `/agents` in a session).
5. When happy, delete the three `.pre-crew` backups in the private repo. To undo before that, remove the symlinks and rename the backups back.

## What `npm run crew-check` enforces

Layer 1 of the crew tests (#53). It reads files; it never runs a piece, a hook or a shell block, and calls no model. It also runs inside `npm test`, so CI runs it.

| Rule | Applies to | Fails when |
|---|---|---|
| `front-matter` | agents, skills | the file has no `---` block at the top |
| `tools` | agents | `tools:` is missing or empty |
| `model` | agents | `model:` is missing, or not `haiku`, `sonnet` or `opus` |
| `access` | agents | `access:` is present and not `read` or `write` |
| `read-only-writes` | agents | `access: read` and `tools:` lists `Write`, `Edit`, `MultiEdit`, `NotebookEdit` or `Bash` |
| `publishes` | agents | the text holds `git push`, `gh pr create`, `gh pr merge`, `gh pr comment`, `gh issue comment`, `gh release`, any `gh api`, `npm run ask` or "ask wrapper", and front matter lacks `publishes: reviewed`. `disable-model-invocation` does not satisfy it: it is not an agent field |
| `disable-model-invocation` | skills | the text holds `git push`, `gh pr create`, `gh pr merge`, `gh pr comment`, `gh issue comment`, `gh release`, any `gh api`, `npm run ask` or "ask wrapper", and front matter lacks `disable-model-invocation: true` |
| `link` | agents, skills | a relative markdown link (not web, not `#anchor`, not absolute) points at a file that is not there; links inside code are skipped |
| `shell` | agents, skills, hooks | a fenced `sh`, `bash` or `shell` block, or a `hooks/*.sh` file, fails `bash -n` |

### The read-only marker

`access: read` in an agent's front matter says the agent never changes anything. It is a promise the checker holds the tool list to. Bash counts as a write tool because a shell can write; a read-only agent that needs `git diff` gets the diff handed to it, or leaves `access` out and is reviewed as a writer. `access: write` and no `access` make no promise and are not checked further. The rule is deliberately about the declared tool list, not about what a prompt asks for.

Any `gh api` counts, whatever its flags or line breaks: telling a read from a write by regex missed continuation lines and a GET later on the line, and a piece that calls the API is reviewed and marked anyway. The publishing rule matches the text, so a piece that only says "never `git push`" is flagged too. Set `disable-model-invocation: true` on a skill that does, since Claude Code honours it there. An agent has no such switch, so the checker asks for `publishes: reviewed` and the review of what it publishes is the control.

## Fixtures

`src/crew/fixtures/crew/<case>/` are small made-up crew folders, `good` and one per rule. Add a fixture for every real failure (#53, "every real failure becomes a fixture").

## Layer 3, seeded evals

Checked 2026-12-14 with `claude plugin eval --help` (Claude Code 2.1.334); no case was run, so nothing was spent. The command loads a plugin and runs `evals/**/case.yaml` (or `prompt.md` plus `graders/*.md`) against it, several runs per case, scores them with free and model-judged graders, and exits 1 when a case falls below `--threshold`. It also has `--runs`, `--max-cost-usd`, `--tag` and `--case` filters, and an optional scaffold script per case.

It covers the runner and the pass-on-a-threshold part of layer 3. It does not cover what the plan asks of every model call (step 4): each run is a full `claude` child on the owner's own credential, so it does not go through the `ask` wrapper, and the wrapper's tags, caps, per-lane tool list, `STOP` and cost log do not apply. It wants the crew packaged as a plugin with a manifest, it publishes an HTML report to claude.ai unless `--no-publish` is given, and its LLM grader is a model call outside our caps. Decision: layer 3 waits for the `ask` wrapper (#33). Then either seeded cases run through `ask` with our own small runner, or `claude plugin eval` is used with `--no-publish`, a `--max-cost-usd` and the wrapper's rules written into the plugin; decide that with the first real case.
