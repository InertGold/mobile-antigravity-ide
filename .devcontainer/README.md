# Prebuilt Devbox Image

[devcontainer.json](./devcontainer.json) pulls the public prebuilt image **`ghcr.io/inertgold/mobile-antigravity-ide-devbox:latest`** directly by default so fresh GitHub Codespaces boot quickly without rebuilding `../docker/Dockerfile` on every creation.

That image is built and published automatically by [.github/workflows/build-devbox.yml](../.github/workflows/build-devbox.yml) whenever changes under `docker/**` are pushed to `main` (or when triggered manually via `workflow_dispatch`).

## Switching Back to Local Dockerfile Build (Forks / Dockerfile Edits)

If you fork this repository before publishing your own GHCR package, or want to test edits to `../docker/Dockerfile` locally in Codespaces, replace `"image"` in `devcontainer.json` with `"build"`:

```json
{
  "name": "Antigravity Mobile IDE",
  "build": {
    "dockerfile": "../docker/Dockerfile",
    "context": "..",
    "cacheFrom": [
      "ghcr.io/inertgold/mobile-antigravity-ide-devbox:latest"
    ]
  },
  "features": {
    "ghcr.io/devcontainers/features/sshd:1": {}
  },
  "remoteUser": "vscode"
}
```
