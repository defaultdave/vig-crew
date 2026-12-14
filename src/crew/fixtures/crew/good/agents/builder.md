---
name: builder
description: Builds a change and hands it back
model: sonnet
access: write
publishes: reviewed
tools:
  - Read
  - Write
  - Bash
---
Build it. Only the owner runs `git push`.
