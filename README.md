<h1>
  <img src="./public/favicon.svg" width="34" height="34" alt="Sing Sub"> Sing Sub
</h1>

[简体中文](README_zh-CN.md) · [Operations](docs/README.md) · [License](LICENSE)

![Version 3.1.9](https://img.shields.io/badge/version-3.1.9-e64980)

Sing Sub is a self-hosted web app for editing and distributing [sing-box](https://sing-box.sagernet.org/) configurations on Cloudflare Workers and R2.

## Deployment

1. Enable Workers and R2 in Cloudflare and fork this repository.
2. Under the Worker's **Settings → Builds**, connect your fork and set the production branch to `main`.
3. Set the build command to `npm run build` and the deploy command to `npm run deploy:cloudflare`.
4. Add `SING_SUB_ADMIN_PASSWORD` as an encrypted build secret with at least 12 UTF-8 bytes. Deploy and sign in at the Worker URL with that password.

Existing installations using the v2 workspace format must [upgrade through 3.1.2](docs/operations/workspace-upgrade.md) first.

## Usage

Add a node set and template under **Resources**, then combine them under **Profiles** to create a private subscription. Rule set links are public. Resetting the subscription token invalidates existing profile links.

Connect a private repository under **Settings → Repository** to enable optional [GitHub sync](docs/operations/github-sync.md) or [SRS compilation](docs/operations/srs-compiler.md).
