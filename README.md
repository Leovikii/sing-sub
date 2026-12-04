<h1>
  <img src="./public/favicon.svg" width="34" height="34" alt="Sing Sub"> Sing Sub
</h1>

[简体中文](README_zh-CN.md) · [Operations](docs/README.md) · [License](LICENSE)

**Development version 3.2.0-alpha.1**

Sing Sub is a self-hosted web app for editing and distributing [sing-box](https://sing-box.sagernet.org/) configurations on Cloudflare Workers and R2.

## Deployment

1. Enable R2 on your Cloudflare account. Set the scoped `CLOUDFLARE_API_TOKEN` and your `SING_SUB_ADMIN_EMAIL` in the shell.
2. Run `npm ci` and `npm run deploy`. The installer enables email one-time PIN and Passkey for Sing-Sub in Cloudflare Access and grants access to the configured email address. This address can sign in without Cloudflare account membership.
3. Open the URL printed by the installer to sign in with an email code or enroll a Passkey on the Access login page. For an existing Sing-Sub Access installation, rerun `npm run deploy` with the original administrator email to enable both methods.
4. For automatic code updates, connect your fork under **Settings → Builds**. Set the build and deploy commands to `npm run build` and `npm run deploy:cloudflare`.

See the [deployment guide](docs/operations/release-and-recovery.md) for token permissions and the [upgrade guide](docs/operations/workspace-upgrade.md) for existing installations.

## Usage

Add a node set and template under **Resources**, then combine them under **Profiles** to create a private subscription. Resetting the subscription token invalidates existing profile links.

Manage your subscription token and connect a private repository under **Settings → Connections**. See the [GitHub sync guide](docs/operations/github-sync.md).
