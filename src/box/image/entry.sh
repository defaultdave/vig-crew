#!/bin/sh
# Runs inside the box, under `timeout -s KILL <wall>` set by the runner, so the wall-clock limit holds even if the runner dies.
# Probe first. If it finds a route open, the run ends here as "could not run" (exit 97) and the code is never unpacked.
# Then /in/code.tar, when present, is unpacked into /work and each argument is run there as a shell command.
# Exit codes of the commands go to /out/exit-codes.txt, one "<n> <code>" line each.
# The runner holds our stdin open for the whole run. If it dies, stdin closes, and this kills every process in the container.
# (A background job gets /dev/null for stdin, so the real stdin is passed on as fd 3.)
exec 3<&0
( cat <&3 > /dev/null; kill -KILL -1 ) &
node /box/probe.mjs --out /out/probe.json > /dev/null || { echo "box: probe found a route open or could not check one" >&2; exit 97; }
[ -f /in/code.tar ] && tar -xf /in/code.tar -C /work --no-same-owner --no-same-permissions
cd /work || exit 98
n=0
for cmd in "$@"; do
  n=$((n + 1))
  sh -c "$cmd" > "/out/cmd-$n.log" 2>&1
  echo "$n $?" >> /out/exit-codes.txt
done
exit 0
