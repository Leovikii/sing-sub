<h1>
  <img src="./public/favicon.svg" width="34" height="34" alt="Sing Sub"> Sing Sub
</h1>

[简体中文](README_zh-CN.md) · [Operations](docs/README.md) · [License](LICENSE)

**Development version 3.2.0-alpha.2**

Sing Sub is a self-hosted web app for editing and distributing [sing-box](https://sing-box.sagernet.org/) configurations on Cloudflare Workers and R2.

## Deployment

1. On GitHub, select **Fork → Create fork**. In the target Cloudflare account, open **R2 Object Storage** and follow the prompts to enable it.
2. In Cloudflare, open **My Profile → API Tokens → Create Token → Create Custom Token**. Grant **Account → Zero Trust → Write**, scoped to the account you will deploy to. Copy the token for the next step.
3. In Cloudflare, open **Workers & Pages → Create application → GitHub** and select your fork. Name the Worker `sing-sub`, set the production branch to `main`, and keep the default Workers Builds deployment authorization. Set the build command to `npm run build` and deploy command to `npm run deploy:cloudflare`.
4. Under **Workers & Pages → sing-sub → Settings → Build → Build variables and secrets**, add the production build settings below.

   | Name | Type | Value |
   | --- | --- | --- |
   | `CLOUDFLARE_ACCOUNT_ID` | Variable | Optional. Set your account ID if the installer cannot select an account automatically |
   | `SING_SUB_ADMIN_EMAIL` | Secret | An administrator email you can access |
   | `SING_SUB_ACCESS_API_TOKEN` | Secret | [A temporary token with Zero Trust Write for your account](docs/operations/release-and-recovery.md#首次安装) |

5. Open **Deployments → View build history**. If the first build started before you added the secrets, retry it. Open the Worker URL from the successful build and sign in with an email code.
6. After verifying sign-in, remove the two setup secrets from **Settings → Build** and revoke the temporary Zero Trust token in **My Profile → API Tokens**. Future updates to your fork's `main` deploy automatically.

To add an administrator, open **Zero Trust → Access controls → Applications → Sing Sub · sing-sub → Policies**. Edit **Sing Sub administrator** and add their address under **Include → Emails**. Everyone on the list can manage the same workspace.

Already running Sing Sub? See the [upgrade guide](docs/operations/workspace-upgrade.md) before deploying.

## Usage

Add a node set and template under **Resources**, then combine them under **Profiles** to create a private subscription. Resetting the subscription token invalidates existing profile links.

Manage your subscription token and connect a private repository under **Settings → Connections**. See the [GitHub sync guide](docs/operations/github-sync.md).
