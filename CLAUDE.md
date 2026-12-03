@AGENTS.md

## Token-Efficiency & Minimalism

1. Keep responses, plans and explanations short and direct: no filler, no restating the request, no refactors nobody asked for.
2. Read only the files and line ranges the current task needs. Don't scan unrelated folders or repeat whole-file dumps.
3. Write minimal, targeted code (YAGNI): no over-built abstractions, wrapper layers or speculative features.
4. Never skip these for brevity: input validation, admin auth checks, CSRF protection, secret scrubbing, essential tests.
