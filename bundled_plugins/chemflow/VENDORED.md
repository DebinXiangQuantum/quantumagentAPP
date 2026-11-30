# Vendored ChemFlow runtime

This directory contains the ChemFlow sources required by QuantumAgentApp's
bundled `chemflow` agent plugin.

- Upstream snapshot: Qchemflow commit `190fb65dd208d8958dc17109139830e92c4790cd`
- Vendored paths: `src/chemflow`, `plugin`, and `pyproject.toml`
- Runtime environment: `./.venv`, created by `bootstrap-runtime.sh` and ignored by Git

The source is kept inside the App so the backend and node worker do not resolve
an adjacent checkout or a user-installed `chemflow` command at runtime.
