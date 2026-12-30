# Prebuilt Devbox Image Toggle

By default, [devcontainer.json](./devcontainer.json) builds `../docker/Dockerfile` directly so fresh GitHub Codespaces always work out of the box—even when the repository is forked or the GHCR package is still private or unbuilt.

Once [.github/workflows/build-devbox.yml](../.github/workflows/build-devbox.yml) has published `ghcr.io/<owner>/mobile-antigravity-ide-devbox:latest` (and you have set its GHCR package visibility to **Public** or granted Codespaces package read access), you can cut cold creation time by switching `devcontainer.json` from `"build"` to `"image"`:

```json
{
  "name": "Antigravity Mobile IDE",
  "image": "ghcr.io/<owner>/mobile-antigravity-ide-devbox:latest",
  "features": {
    "ghcr.io/devcontainers/features/sshd:1": {}
  },
  "remoteUser": "vscode"
}
```

Alternatively, keep `"build"` to always pick up local Dockerfile edits while pulling cached layers from GHCR:

```json
"build": {
  "dockerfile": "../docker/Dockerfile",
  "context": "..",
  "cacheFrom": [
    "ghcr.io/<owner>/mobile-antigravity-ide-devbox:latest"
  ]
}
```
