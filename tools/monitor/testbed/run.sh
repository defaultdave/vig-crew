#!/bin/bash
# Runs one vig-crew-monitor test scenario as a real, typed Claude Code session.
#
#   tools/monitor/testbed/run.sh <scenario>
#   tools/monitor/testbed/run.sh list
#   tools/monitor/testbed/run.sh reset        # rebuild the testbed only
#   tools/monitor/testbed/run.sh caps-restore # put the builder cap back to 5
#
# Run it in a terminal tab. It rebuilds the scratch repo (default
# ~/crew-monitor-testbed) from ./template, releases any squads a previous
# testbed run left in the Dispatcher, then starts `claude` with the scenario's
# command as the typed first prompt, so the command runs as a command and the
# vig-crew-monitor emitter opens a run for it. A command in a start-session brief
# does neither.
#
# Environment: VIG_CREW_TESTBED (scratch repo path), TESTBED_MODEL (default sonnet),
# TESTBED_MODE (permission mode, default auto).
set -euo pipefail

HERE=$(cd "$(dirname "$0")" && pwd)
TB=${VIG_CREW_TESTBED:-$HOME/crew-monitor-testbed}
MODEL=${TESTBED_MODEL:-sonnet}
MODE=${TESTBED_MODE:-auto}
DISPATCHER=$HOME/.claude/bin/dispatcher.sh
DB=$HOME/.claude/office/office.db
# The review-pr scenario reviews a local fixture branch of the testbed (no PR, no remote), built from ./fixture.
FIXTURE_BRANCH=fixture/word-count

TICKET_A='slugify: add an exported slugify(text) to src/text.js that lowercases, replaces every run of characters other than a-z and 0-9 with one hyphen, and strips hyphens from both ends. Acceptance criteria: (1) slugify("  Hello, World!  ") returns "hello-world"; (2) slugify("a--b__c") returns "a-b-c"; (3) slugify("") returns ""; (4) one table-driven test in src/text.test.js covers all three; (5) npm test passes. in_scope_globs: src/text.js, src/text.test.js'
TICKET_B='word count: add src/words.js exporting countWords(text), the number of whitespace-separated words, with 0 for an empty or all-whitespace string. Acceptance criteria: (1) countWords("one two  three") returns 3; (2) countWords("   ") returns 0; (3) one table-driven test in src/words.test.js covers both; (4) npm test passes. in_scope_globs: src/words.js, src/words.test.js'

usage() {
  cat <<'EOF'
Scenarios (each rebuilds the testbed first):
  pm          /pm in the testbed: one pm run, no agents
  loop-one    /senior --loop on ticket A: one unit, senior then review, Dispatcher unit_start/unit_end
  loop-two    loop-one, then you paste ticket B into the same session: two unit rows in one run
  cap         loop-two with the builder cap at 1: the second senior logs lease_refused (shadow, never blocks)
  review-pr   /review-pr on a local fixture branch of the testbed: review, qa, specialists
Other:
  list | reset | caps-restore
EOF
}

release_testbed_squads() {
  [ -x "$DISPATCHER" ] && [ -f "$DB" ] || return 0
  local ids
  ids=$(sqlite3 "file:$DB?mode=ro" "SELECT id FROM squads WHERE repo = '$TB' AND status IN ('active','stalled');" 2>/dev/null || true)
  for id in $ids; do
    "$DISPATCHER" release-squad "$id" parked >/dev/null && echo "released leftover squad $id (parked)"
  done
}

reset_testbed() {
  if [ -e "$TB" ] && [ ! -f "$TB/.monitor-testbed" ]; then
    echo "refusing: $TB exists and has no .monitor-testbed marker" >&2
    exit 1
  fi
  release_testbed_squads
  rm -rf "$TB"
  cp -R "$HERE/template" "$TB"
  touch "$TB/.monitor-testbed"
  git -C "$TB" init -q -b main
  git -C "$TB" add -A
  git -C "$TB" commit -q -m "testbed: initial"
  # The fixture branch: one small, reviewable change, then back to main.
  git -C "$TB" switch -q -c "$FIXTURE_BRANCH"
  cp "$HERE"/fixture/words.js "$HERE"/fixture/words.test.js "$TB/src/"
  git -C "$TB" add -A
  git -C "$TB" commit -q -m "fixture: add countWords"
  git -C "$TB" switch -q main
  echo "testbed rebuilt at $TB ($(git -C "$TB" rev-parse --short HEAD))"
}

launch() { # <cwd> <name> <first prompt>
  cd "$1"
  exec claude --model "$MODEL" --permission-mode "$MODE" --name "$2" "$3"
}

banner_next() {
  printf '\n==== When the first unit has dispatched its senior and the session is idle, paste this into the session: ====\n\n%s\n\n' "/senior --loop \"$TICKET_B\""
  printf '%s\n' "/senior --loop \"$TICKET_B\"" > "$TB/NEXT.txt"
  echo "(also saved to $TB/NEXT.txt)"
  sleep 3
}

case "${1:-list}" in
  list|-h|--help) usage ;;
  reset) reset_testbed ;;
  caps-restore) "$DISPATCHER" caps set builder 5 ;;
  pm)
    reset_testbed
    launch "$TB" "testbed pm" "/pm" ;;
  loop-one)
    reset_testbed
    launch "$TB" "testbed loop-one" "/senior --loop \"$TICKET_A\"" ;;
  loop-two)
    reset_testbed
    banner_next
    launch "$TB" "testbed loop-two" "/senior --loop \"$TICKET_A\"" ;;
  cap)
    reset_testbed
    "$DISPATCHER" caps set builder 1
    echo "builder cap is 1 until: tools/monitor/testbed/run.sh caps-restore"
    banner_next
    launch "$TB" "testbed cap" "/senior --loop \"$TICKET_A\"" ;;
  review-pr)
    reset_testbed
    launch "$TB" "testbed review-pr" "/review-pr $FIXTURE_BRANCH" ;;
  *) usage; exit 1 ;;
esac
