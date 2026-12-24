---
"@d4ario0/stdx": minor
---

Logging no longer throws. A sink or `context` callback that fails is reported once on `console.error`, and the other sinks still get the message. Batched and file sinks keep writing after a failed batch; `flush()` and `close()` still return the first failure.
