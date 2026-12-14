<h1>
  <img src="./public/favicon.svg" width="34" height="34" alt="Sing Sub"> Sing Sub
</h1>

[简体中文](README_zh-CN.md) · [Operations](docs/README.md) · [License](LICENSE)

![Development version](https://img.shields.io/github/package-json/v/Leovikii/sing-sub/main)

Sing Sub is a self-hosted web app for editing and distributing [sing-box](https://sing-box.sagernet.org/) configurations on Cloudflare Workers and R2.

## Deployment

Already running Sing Sub? See the [upgrade guide](docs/operations/workspace-upgrade.md) before deploying.

### First-time installation

1. On GitHub, select **Fork → Create fork**. In the target Cloudflare account, open **R2 Object Storage** and follow the prompts to enable it.
2. In Cloudflare, open **My Profile → API Tokens → Create Token → Create Custom Token**. Grant **Account → Zero Trust → Write**, scoped to the account you will deploy to. Create and copy the token.
3. In Cloudflare, open **Workers & Pages → Create application → GitHub** and select your fork. Keep the default Workers Builds deployment authorization and enter these settings.

   | Setting | Value |
   | --- | --- |
   | Worker name | `sing-sub` |
   | Production branch | `main` |
   | Build command | `npm run build` |
   | Deploy command | `npm run deploy:cloudflare` |

4. Under **Workers & Pages → sing-sub → Settings → Build → Build variables and secrets**, add two secrets for the production branch.

   | Name | Value |
   | --- | --- |
   | `SING_SUB_ADMIN_EMAIL` | An administrator email address that can receive a sign-in code |
   | `SING_SUB_ACCESS_API_TOKEN` | The temporary token from step 2 |

5. Open **Deployments → View build history**. If the first build started before you added the secrets, retry it. Open the Worker URL from the successful build and sign in with an email code.
6. After verifying sign-in, remove the two setup secrets from the build settings in step 4. Then revoke the temporary token under **My Profile → API Tokens**.

### Updates

Open your fork on GitHub and select **Sync fork → Update branch** to update `main`. If your fork has custom changes, merge the upstream changes into `main` through a pull request. In Cloudflare, open **Deployments → View build history** and check that the build for the new commit succeeded. Existing subscription URLs can still be refreshed.

### Add an administrator

In Cloudflare, open **Zero Trust → Access controls → Applications → Sing Sub · sing-sub → Policies**. Edit **Sing Sub administrator** and add the new address under **Include → Emails**, keeping the existing address. After saving, the new administrator can sign in with an email code and manage the same workspace.

For local deployment, Passkeys, and build troubleshooting, see the [deployment guide in Chinese](docs/operations/release-and-recovery.md).

## Usage

Add nodes and a template under **Resources**, then combine them under **Profiles** to create a private subscription. Resetting the subscription token invalidates existing profile links.

Manage your subscription token and connect a private repository under **Settings → Connections**. See the [GitHub sync guide](docs/operations/github-sync.md).
