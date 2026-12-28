# Sing-Sub agent entry

Before changing this repository, read [`docs/agent/README.md`](docs/agent/README.md) and follow its routing instructions.

Public READMEs are user documentation, not the engineering plan or progress ledger.

Long-lived rules:

- `3.0.0` is the rollback baseline. Never present prereleases as stable releases.
- Do not deploy production, rotate secrets, alter production R2 data, or publish a release without explicit user authorization.
- Browser code must use the typed client in `src/api`; never call Worker storage or global `fetch` from features.
- Before designing or editing Mantine UI, consult `https://mantine.dev/llms.txt` (or local `node_modules/@mantine/*` types when offline); never guess Mantine 9 APIs from memory.
- Runtime UI dependencies must use an OSI-approved open-source license with no license key, revenue/headcount/funding restriction, or annual renewal.
- Record durable architectural or format decisions in `docs/agent/decisions.md` before implementation, and update `docs/agent/progress.md` after each completed task.
- Preserve user changes and keep mechanical refactors separate from behavior changes.
