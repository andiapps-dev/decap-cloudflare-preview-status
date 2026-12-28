---
slug: decap-cloudflare-preview-status
order: 70
name: "Decap + Cloudflare Pages"
title: "Real build status and Bulk Publish for Decap CMS on Cloudflare Pages | andiApps"
description: "Cloudflare Pages Functions that give Decap CMS editors accurate preview status, and let them combine several drafts into one production build."
heading: "Decap CMS on Cloudflare Pages, with real build status"
lead: "Editors see whether their preview is building, ready or failed, and can publish a batch of drafts as a single production build instead of one per entry."
card: "Accurate preview status for Decap CMS on Cloudflare Pages, plus Bulk Publish: combine several drafts, review them, and ship one production build."
kind: "Developer tool · Decap CMS"
color: blue
tags: ["Decap CMS", "Cloudflare Pages", "Functions", "GitHub"]
command: "npm install @andiapps-dev/decap-cloudflare-preview-status"
package: true
os: "Cloudflare Pages"
category: DeveloperApplication
desktop:
  file: bulk-publish.png
  alt: "The Bulk Publish page with three drafts ticked, ready to combine and preview"
---
## What it does

Decap's editorial workflow opens a branch and pull request for every save, and Cloudflare Pages builds each one. Decap's own "Check for Preview" link never appears on Cloudflare Pages, because Cloudflare does not post the kind of GitHub status Decap looks for. This package fills that gap and adds a few things on top.

- **Real preview status.** A webhook turns Cloudflare's build result into the GitHub commit status Decap expects, and a banner in `/admin` shows the build as building, ready or failed, with timing.
- **Bulk Publish.** Combine several open drafts into one scratch branch, review the combined preview, then publish. One production build instead of one per entry, and nothing goes live until you say so.
- **Cleanup Worker.** A scheduled Worker deletes superseded preview and production deployments that Cloudflare never removes on its own.

## Install

```
npm install @andiapps-dev/decap-cloudflare-preview-status
```

The package is on GitHub Packages, which needs a token with `read:packages` to install even though it is public. The [README](https://github.com/andiapps-dev/decap-cloudflare-preview-status#install) shows the `.npmrc` to add.

Add a `postinstall` script that runs the package's sync, so each install copies the Functions and admin files into your project, then add the environment variables and a GitHub webhook. The [README](https://github.com/andiapps-dev/decap-cloudflare-preview-status#install) has every step and the variable list.

## Good to know

It is built for Decap's `github` backend with `editorial_workflow`, and for classic Cloudflare Pages connected to your repository. Tokens are kept narrow: the status Function needs only commit-status write on one repository and a read-only Cloudflare token. Bulk Publish uses the signed-in editor's own GitHub token.

Not affiliated with Decap CMS, Cloudflare or GitHub. The names are used only to describe compatibility.

Free and open source under the MIT license.
