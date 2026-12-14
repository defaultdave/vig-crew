---
name: scout
description: Reads a folder and reports what is in it
model: haiku
access: read
tools: Read, Grep, Glob
---
Read the files asked for and report. See the [tidy skill](../skills/tidy/SKILL.md) and [the guard](../hooks/guard.sh).

A link in code is not checked: `[x](../nowhere.md)`.

```sh
ls -1 | sort
```
