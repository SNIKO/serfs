---
"serfs-ai": minor
---

Remove the built-in dashboard and its HTTP API, including the REST routes and server-sent events. Remove the `dashboard` option from `createSerfs()` calls. In-process events and job cancellation remain available through `serfs.on()` and `serfs.stopJob()`.
