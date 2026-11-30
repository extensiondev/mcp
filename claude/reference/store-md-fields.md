# STORE.md fields

Generated from the parser's own declarations in `src/lib/store-md-declarations.ts`, the lists `src/lib/store-md-listing.ts` matches against (`STORE_FIELDS`, `BULLET_KEYS`, `SUBSECTION_KEYS`, the section names and the limits); do not edit by hand. Regenerate with `pnpm docs:tools`. A test fails when this file and the parser disagree. These are the lines `extension_submit` `preflight` and `sync-listing` read from a project's STORE.md, per store; the line column is the label the platform's requirements name in `satisfiedBy: "store-md: <line>"`.

## How a line is resolved

- A `##` heading is matched by prefix, case aside: `## Listing`, `## Privacy and data use`, and a store section by the store its heading names (chrome or chrome-web-store, firefox or amo, edge, safari or app store), so `## Firefox Add-ons`, `## firefox-amo` and `## AMO` are one section; the first section for a store wins. A `###` heading inside a store section is matched by prefix the same way.
- A line is a `- Key: value` bullet; the key is case-insensitive, and the value may continue on the indented lines below it. A value whose first word is TODO or TBD, in capitals, counts as absent, and the answer names the line it left out. HTML comments are skipped.
- The section column is the line's home. A line is also read from the sections in the also-read-from column, and the home wins when both carry one; a store section's own `- Key:` lines, at the top of the section or under any of its `###` sub-headings (the `### Permissions justification` bullets aside), are read with the same keys as `## Listing` and win for that store alone.
- A single-value line is read up to a trailing parenthetical that names a store. `- Category: Productivity (Chrome: Tools, Safari: Utilities)` reads `Productivity` for every store and the named store's own value where the note gives one, with a colon; the same `(Store: value)` note works on the name, subtitle, summary, license, support email, homepage and review contact lines. A `- Category:` line of several categories reads a plain `(Chrome Web Store)` note as the stores that category is for. A parenthetical that names no store is a remark: kept out of the license, support email and homepage, left in the prose lines.
- A `- Category:` line under a store's own section is that store's category in place of the `## Listing` value, for that store alone, and a trailing parenthetical on it is a remark; where the `## Listing` name is not one of a store's own categories and no such line exists, a built-in map sends the nearest name that store has (Chrome's Accessibility reaches Firefox Add-ons as Other) and the sync answer says so, naming the line to add to choose another.
- A listing in another language is its own section, `## Listing (<language>)`, with the language's BCP 47 tag (`## Listing (pt-BR)`, `## Listing (de)`; `pt_BR` reads the same), holding the same `- Name:`, `- Summary:` and `- Description:` lines as `## Listing`; every other line stays in `## Listing` and holds for every language. A language the package ships under `_locales/<language>/` with no section of its own takes its Name and Summary from that folder's messages for the manifest's `name` and `description`. `sync-listing` sends each language to Firefox Add-ons as that language's name, summary and description on the add-on; Google's and Microsoft's APIs take no listing text and the App Store push writes the default language only, so for chrome, edge and safari the answer's `localized` row names each language and the file its text is in, and nothing is sent.
- A line that is present but over its limit or not in the shape the reader takes is left out of the sync and named, with its reason, in `skipped`; the preflight's `storeMd` block names the same line with the shape it wants.
- `### Reviewer notes` under `## Firefox Add-ons` says how to rebuild a package whose code is bundled, minified or generated, as the scripts of every engine build are: the line "Build from source with Node <version>, <package manager> <version> and Extension.js <version>: run <install command>, then <build command>." with the versions that built the upload, which the preflight compares with that build, and that the source is attached to the submission or where it is. Firefox's source code submission policy asks for both (https://extensionworkshop.com/documentation/publish/source-code-submission/).
- Screenshots and the icon are never read from STORE.md. The icon comes from the build the store receives, and screenshots reach the per-store listing record only through the `screenshots` input of `sync-listing` (PNG paths inside the project, written by `extension_screenshot` with `forStore`); a `- Screenshots:` line is never uploaded from; `skipped` names how many image files it lists and that `sync-listing` takes them as its `screenshots` input, in the same words for every store, and drops that entry when the call passed `screenshots`.

## chrome (Chrome Web Store, `## Chrome Web Store`)

10 fields.

| line | section | also read from | field | limit |
| --- | --- | --- | --- | --- |
| `- Name:` | `## Listing` | `## Chrome Web Store` | `title` | up to 100 characters |
| `- Summary:` | `## Listing` | `## Chrome Web Store` | `shortDescription` | up to 250 characters |
| `- Description:` | `## Listing` | `## Chrome Web Store` | `fullDescription` | paragraphs indented below the bullet, up to 16,000 characters |
| `- Category:` | `## Listing` | `## Chrome Web Store` | `categories` | up to 5 names of 100 characters each; one name for every store, `<name> (Chrome), <name> (Firefox)` per store, `<name> (Chrome: <name>, Safari: <name>)` with the stores that differ, or `- Category: <name>` under `## Chrome Web Store` for that store alone |
| `- Support email:` | `## Listing` | `## Chrome Web Store` | `supportEmail` | an email address, up to 200 characters |
| `- Privacy policy URL:` | `## Privacy and data use` | `## Listing`, `## Chrome Web Store` | `privacyPolicyUrl` | an http or https URL, up to 2,000 characters |
| `- Homepage:` | `## Listing` | `## Chrome Web Store` | `homepageUrl` | an http or https URL, up to 2,000 characters |
| `### Single purpose` | `## Chrome Web Store` |  | `singlePurpose` | up to 1,000 characters |
| `### Permissions justification` | `## Chrome Web Store` |  | `permissionJustifications` | one `- <permission>: <reason>` bullet each, a host pattern keyed as the manifest spells it (`- *://*/*: Asked for one site at a time when the user allows it; nothing at install.`), up to 50; a permission up to 200 characters, a reason up to 1,000 |
| `- Visibility:` | `## Chrome Web Store` | `## Listing` | `visibility` | public, unlisted or private (trusted testers), under `## Chrome Web Store`, at the top of the section or under any of its `###` sub-headings; unlisted, the least public, when the line is absent |

## firefox (Firefox Add-ons, `## Firefox Add-ons`)

10 fields.

| line | section | also read from | field | limit |
| --- | --- | --- | --- | --- |
| `- Name:` | `## Listing` | `## Firefox Add-ons` | `title` | up to 100 characters |
| `- Summary:` | `## Listing` | `## Firefox Add-ons` | `shortDescription` | up to 250 characters |
| `- Description:` | `## Listing` | `## Firefox Add-ons` | `fullDescription` | paragraphs indented below the bullet, up to 16,000 characters |
| `- Category:` | `## Listing` | `## Firefox Add-ons` | `categories` | up to 5 names of 100 characters each; one name for every store, `<name> (Chrome), <name> (Firefox)` per store, `<name> (Chrome: <name>, Safari: <name>)` with the stores that differ, or `- Category: <name>` under `## Firefox Add-ons` for that store alone |
| `- Support email:` | `## Listing` | `## Firefox Add-ons` | `supportEmail` | an email address, up to 200 characters |
| `- Privacy policy URL:` | `## Privacy and data use` | `## Listing`, `## Firefox Add-ons` | `privacyPolicyUrl` | an http or https URL, up to 2,000 characters |
| `- Homepage:` | `## Listing` | `## Firefox Add-ons` | `homepageUrl` | an http or https URL, up to 2,000 characters |
| `- License:` | `## Firefox Add-ons` | `## Listing` | `license` | up to 100 characters, asked only when a Firefox version goes to the listed audience, because Firefox Add-ons refuses a listed version without one, and never otherwise |
| `### Reviewer notes` | `## Firefox Add-ons` |  | `reviewerNotes` | up to 8,000 characters |
| `### Release notes` | `## Firefox Add-ons` |  | `releaseNotes` | up to 8,000 characters |

## edge (Edge Add-ons, `## Edge Add-ons`)

11 fields.

| line | section | also read from | field | limit |
| --- | --- | --- | --- | --- |
| `- Name:` | `## Listing` | `## Edge Add-ons` | `title` | up to 100 characters |
| `- Summary:` | `## Listing` | `## Edge Add-ons` | `shortDescription` | up to 250 characters |
| `- Description:` | `## Listing` | `## Edge Add-ons` | `fullDescription` | paragraphs indented below the bullet, up to 16,000 characters |
| `- Category:` | `## Listing` | `## Edge Add-ons` | `categories` | up to 5 names of 100 characters each; one name for every store, `<name> (Chrome), <name> (Firefox)` per store, `<name> (Chrome: <name>, Safari: <name>)` with the stores that differ, or `- Category: <name>` under `## Edge Add-ons` for that store alone |
| `- Search terms:` | `## Listing` | `## Edge Add-ons` | `searchTerms` | a comma list, up to 16 terms of 100 characters each |
| `- Support email:` | `## Listing` | `## Edge Add-ons` | `supportEmail` | an email address, up to 200 characters |
| `- Privacy policy URL:` | `## Privacy and data use` | `## Listing`, `## Edge Add-ons` | `privacyPolicyUrl` | an http or https URL, up to 2,000 characters |
| `- Homepage:` | `## Listing` | `## Edge Add-ons` | `homepageUrl` | an http or https URL, up to 2,000 characters |
| `### Single purpose` | `## Edge Add-ons` | `## Chrome Web Store` | `singlePurpose` | up to 1,000 characters |
| `### Permissions justification` | `## Edge Add-ons` | `## Chrome Web Store` | `permissionJustifications` | one `- <permission>: <reason>` bullet each, a host pattern keyed as the manifest spells it (`- *://*/*: Asked for one site at a time when the user allows it; nothing at install.`), up to 50; a permission up to 200 characters, a reason up to 1,000 |
| `### Certification notes` | `## Edge Add-ons` |  | `certificationNotes` | up to 8,000 characters |

## safari (App Store (Safari), `## Safari`)

17 fields.

| line | section | also read from | field | limit |
| --- | --- | --- | --- | --- |
| `- Name:` | `## Listing` | `## Safari` | `title` | up to 100 characters |
| `- App Store name:` | `## Safari` | `## Listing` | `appStoreName` | up to 30 characters |
| `- Subtitle:` | `## Listing` | `## Safari` | `subtitle` | up to 30 characters |
| `- Summary:` | `## Listing` | `## Safari` | `shortDescription` | up to 250 characters |
| `- Description:` | `## Listing` | `## Safari` | `fullDescription` | paragraphs indented below the bullet, up to 16,000 characters |
| `- Category:` | `## Listing` | `## Safari` | `categories` | up to 5 names of 100 characters each; one name for every store, `<name> (Chrome), <name> (Firefox)` per store, `<name> (Chrome: <name>, Safari: <name>)` with the stores that differ, or `- Category: <name>` under `## Safari` for that store alone |
| `- Search terms:` | `## Listing` | `## Safari` | `searchTerms` | a comma list, up to 16 terms of 100 characters each, 100 characters joined by commas |
| `- Support email:` | `## Listing` | `## Safari` | `supportEmail` | an email address, up to 200 characters |
| `- Privacy policy URL:` | `## Privacy and data use` | `## Listing`, `## Safari` | `privacyPolicyUrl` | an http or https URL, up to 2,000 characters |
| `- Homepage:` | `## Listing` | `## Safari` | `homepageUrl` | an http or https URL, up to 2,000 characters |
| `### Reviewer notes` | `## Safari` |  | `reviewerNotes` | up to 8,000 characters |
| `- Review contact name:` | `## Safari` | `## Listing` | `reviewContactName` | up to 100 characters |
| `- Review contact email:` | `## Safari` | `## Listing` | `reviewContactEmail` | an email address, up to 200 characters |
| `- Review contact phone:` | `## Safari` | `## Listing` | `reviewContactPhone` | an E.164 phone number, up to 20 characters |
| `- Support URL:` | `## Listing` | `## Safari` | `supportUrl` | an http or https URL, up to 2,000 characters |
| `- Release:` | `## Safari` | `## Listing` | `releaseMode` | manual or after approval, under `## Safari`: whether Apple's approval may publish the App Store version at once; manual, the least public, when the line is absent: the review act sets the App Store version to manual release before sending it, or to release automatically after approval when the line says after approval, and the preflight warns on what App Store Connect holds now |
| `- Copyright:` | `## Safari` | `## Listing` | `copyright` | the year and the rights holder, for example 2026 Example, Inc., up to 200 characters |
