---
name: tidy
description: Tidies a folder
---
Parse check only, never run:

```bash
touch never-run.marker
echo "done"
```

```text
not shell, so not parsed: if then
```
