<h1>
  <img src="./public/favicon.svg" width="34" height="34" alt="Sing Sub"> Sing Sub
</h1>

[简体中文](README_zh-CN.md) · [Operations](docs/README.md) · [License](LICENSE)

**Development version 3.2.0-alpha.1**

Sing Sub is a self-hosted web app for editing and distributing [sing-box](https://sing-box.sagernet.org/) configurations on Cloudflare Workers and R2.

## Deployment

1. Fork this repository and enable R2 in Cloudflare. Under **Workers & Pages → Create application → GitHub**, select your fork and name the Worker `sing-sub`.
2. Select `main` as the production branch. Set the build command to `npm run build` and the deploy command to `npm run deploy:cloudflare`.
3. Keep the default Workers Builds deployment authorization. Add the installation settings under **Cloudflare dashboard → Workers & Pages → sing-sub → Settings → Build → Build variables and secrets**.

   | Name | Type | Value |
   | --- | --- | --- |
   | `CLOUDFLARE_ACCOUNT_ID` | Variable | Optional. Set your account ID if the installer cannot select an account automatically |
   | `SING_SUB_ADMIN_EMAIL` | Secret | An administrator email you can access |
   | `SING_SUB_ACCESS_API_TOKEN` | Secret | [A temporary token with Zero Trust Write for your account](docs/operations/release-and-recovery.md#首次安装) |

4. Deploy and open the Worker URL. Sign in with an email code, then enroll a Passkey from the Access login page if desired.
5. After verifying sign-in, remove the two setup secrets from the build settings and revoke the temporary Zero Trust token. Future pushes to `main` deploy automatically.

Already running Sing Sub? See the [upgrade guide](docs/operations/workspace-upgrade.md) before deploying.

## Usage

Add a node set and template under **Resources**, then combine them under **Profiles** to create a private subscription. Resetting the subscription token invalidates existing profile links.

Manage your subscription token and connect a private repository under **Settings → Connections**. See the [GitHub sync guide](docs/operations/github-sync.md).
