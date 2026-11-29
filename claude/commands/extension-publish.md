---
description: Get an extension through store review (Chrome Web Store, Firefox Add-ons, Edge Add-ons, App Store for Safari)
argument-hint: "[chrome|firefox|edge|safari|all]"
---

Take the current extension to store review. The user said: $ARGUMENTS

## Parse arguments

Default to `chrome` and `firefox`. `all` means chrome, firefox, edge and safari. Accept any comma-separated mix.

## Steps

1. **Check the manifest.** Call `extension_manifest_validate` for each target browser with `include: ["storeReadiness"]`, which adds the store listing lines (128x128 icon, Firefox data collection declaration) a plain validation only counts. Fix every `buildBlocking` finding before going on; report warnings and every line of `value.storeReadiness`. When a Firefox target has no `browser_specific_settings.gecko.id`, write the provisional ID the answer proposes (`value.proposedGeckoId`) as `firefox:browser_specific_settings.gecko.id`, and tell the owner it locks at the first Firefox submission so they can change it before then.

2. **Build store bundles.** Call `extension_build` with `zip: true` for each target. If it refuses on a blocking manifest error or returns compiler errors in `value.errors`, fix and rebuild.

3. **Look for review risks.** Call `extension_analyze` on each build and flag anything a reviewer rejects:
   - `<all_urls>` or broad host permissions without a reason in the listing
   - remote code (`eval`, `new Function`, scripts loaded from a URL)
   - permissions the code never uses
   - Firefox: a missing `browser_specific_settings.gecko.data_collection_permissions` declaration, which Firefox Add-ons now requires for new add-ons and updates. The owner states what it holds: ask, and propose no value for it
   - a bundle over 10 MB, source maps in the production build, missing 128px icon

Steps 4 to 8 use the extension.dev platform tools (`extension_release_read`, `extension_submission_read`, `extension_approvals_request`, `extension_submit`), which the server lists only when it was started with `--features=local,platform`. If they are not in the tool list, stop here: starting the server with `--features=local,platform` lists them. The zips from step 2 and the findings from step 3 are only the attachments of that store checklist, never the way to share the extension with people.

4. **Pick the build to submit.** Store review runs from a build on extension.dev, not from local files. Call `extension_release_read` with `include: ["releases"]` to find the sha. If no build of this version is listed, say so: a build comes from a push to the project's repository (the platform builds it), not from `extension_publish`, which only makes a build link or a channel link to a build that already exists.

5. **Fill the listing from STORE.md.** Call `extension_submission_read` with `action: "preflight"`, the browsers and `projectPath`. Each store's `storeMd` says which failing listing checks the project's `STORE.md` and the built icon already cover. If it covers any, call `extension_submit` with `action: "sync-listing"`, the browsers, `projectPath`, and `screenshots` (PNG paths inside the project, for example taken with `extension_screenshot`) when the listing has none. A sync that only copies `STORE.md` writes at once; one carrying a value the platform derives answers `approval-required` with an `approvalUrl` per store (`extension_approvals_request` with `act: "extension_submit"` and the same arguments as `args` asks for it without writing anything): give the user each link; a workspace owner approves exactly that listing change. When approved, call it again once per store with `browsers: [store]` and that store's `approvalId`. Report what changed and what the listing still lacks (a privacy policy URL, screenshots), and fix gaps in `STORE.md` rather than in a dashboard.

6. **Rehearse.** Call `extension_submission_read` with `action: "dry-run"`, the browsers and `buildSha`; it sends nothing. Show the per-store credential rows. A store whose credentials are not healthy is fixed in the extension.dev console (the response names the page); drop it from `browsers` or stop.

7. **Submit only on a clear yes.** Ask the user to confirm the exact stores and build. Then call `extension_approvals_request` with `act: "extension_submit"` and the browsers and `buildSha` as `args`; it executes nothing and only asks for the approval.
   - It answers `approval-required` with an `approvalUrl`: give the user that link. A workspace owner approves exactly this submission on extension.dev.
   - When they say it is approved, make the call in `value.runWhenApproved`: `extension_submit` with the same arguments plus the returned `approvalId`. It runs once.

8. **Report.** Call `extension_release_read` for the recorded outcome and review state per store, and give the user each store's listing or dashboard link from the response.

## Rules

- Never submit without the user's confirmation in step 7, and never retry a real submission with a different build or store list under an old `approvalId`; request a new approval.
- Keep the manifest version the project already declares. Extension.js templates use `chromium:manifest_version: 3` and `firefox:manifest_version: 2`, and Firefox Add-ons accepts both; do not migrate a manifest as part of a submission.
- Store credentials are never arguments and never asked for in chat; they live in the extension.dev console.
