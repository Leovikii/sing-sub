<h1>
  <img src="./public/favicon.svg" width="34" height="34" alt="Sing Sub"> Sing Sub
</h1>

[简体中文](README_zh-CN.md) · [Operations](docs/README.md) · [License](LICENSE)

![Version](https://img.shields.io/badge/version-3.2.0--beta.7-blue)

Sing Sub is a self-hosted web app for editing and distributing [sing-box](https://sing-box.sagernet.org/) configurations on Cloudflare Workers and R2.

## Deployment

Already running Sing Sub? See the [upgrade guide](docs/operations/workspace-upgrade.md) before deploying.

### First-time installation

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/Leovikii/sing-sub)

1. Use the button to copy the GitHub repository, select your Cloudflare account and enable R2 if prompted. Check that the Worker is named `sing-sub` and that the commands are `npm run build` and `npm run deploy`. If only the default Wrangler deploy is available, use the [manual setup guide](docs/operations/release-and-recovery.md).
2. [Create a setup token](https://dash.cloudflare.com/?to=/:account/api-tokens&permissionGroupKeys=%5B%7B%22key%22%3A%22teams%22%2C%22type%22%3A%22edit%22%7D%5D&name=Sing%20Sub%20Setup). Check the target account, grant only **Account → Zero Trust → Write** and choose **7 days**.
3. Under **Settings → Build → Build variables and secrets**, add two production branch build secrets. Set `SING_SUB_ADMIN_EMAIL` to your email address and `SING_SUB_ACCESS_API_TOKEN` to the temporary token. Keep both out of Worker runtime variables.
4. If the first build stopped for missing secrets, retry under **Deployments → View build history**. Open the deployed URL and sign in with an email code. The token expires automatically.

The button targets the upstream default branch. The Beta 5 setup page has not been verified on Cloudflare. To select a specific branch, use the [manual setup guide](docs/operations/release-and-recovery.md).

### Updates

For an independent copy, merge upstream changes through a pull request. For a fork, open it on GitHub and select **Sync fork → Update branch** to update `main`. If your fork has custom changes, merge the upstream changes into `main` through a pull request. In Cloudflare, open **Deployments → View build history** and check that the build for the new commit succeeded. Existing subscription URLs can still be refreshed.

### Add an administrator

In Cloudflare, open **Zero Trust → Access controls → Applications → Sing Sub · sing-sub → Policies**. Edit **Sing Sub administrator** and add the new address under **Include → Emails**, keeping the existing address. After saving, the new administrator can sign in with an email code and manage the same workspace.

Local deployment requires Node.js 26.x. For setup, Passkeys, and build troubleshooting, see the [deployment guide in Chinese](docs/operations/release-and-recovery.md).

## Usage

Add nodes and a template under **Resources**, then combine them under **Profiles** to create a private subscription. Resetting the subscription token invalidates existing profile links.

Under **Backup → WebDAV**, enter an existing public HTTPS parent folder and an app password. Sing-Sub creates or reuses `sing-sub/`, tests conditional writes and removes its test file. If missing on first connection, `sing-sub/sing-sub.md` is uploaded immediately in plain text. Daily checks run at 03:17 UTC. A changed ETag triggers a comparison. Matching data syncs automatically. Review differences before pulling or overwriting. [Backup guide](docs/operations/backup.md)

Manage your subscription token under **Settings → Subscription**. Under **Backup**, select modules and download a timestamped Markdown file. Edit the JSON blocks or move whole entries to reorder them. Review changes before restoring. Missing entries in selected modules will be deleted. Other modules stay unchanged. Keep the file private. It may contain subscription URLs and node credentials.

Saving unchanged content keeps the current revision. A restore updates modification times only for added or changed entries. Reordering preserves entry timestamps.

**View changes** previews the effect of undoing the last manual edit. Refreshes and token resets preserve that undo point. The last full export time records file generation only. Keep an independent backup before upgrading because [older revisions expire](docs/operations/workspace-upgrade.md).

Upgrading from GitHub sync? [Convert the old v4 backup](docs/operations/backup.md) locally before retiring your copy. Once you have verified the restore, revoke the dedicated PAT in GitHub **Developer settings → Personal access tokens**.
