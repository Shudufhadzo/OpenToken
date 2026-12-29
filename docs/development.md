# Using and developing OpenToken

See the [README](../README.md) for the Windows setup. Run `npm run dev` for a browser preview at [localhost:4317](http://127.0.0.1:4317/).

## Windows installer

Install Inno Setup 6 and the Windows build tools listed in the README. Run `npm ci` and `dotnet restore tray/OpenToken.csproj --runtime win-x64`, then `npm run build:installer -- --verify`. Set `ISCC` to the compiler path if you installed it in a custom location.

The build publishes to a fresh directory, verifies the official Node.js x64 archive against a pinned SHA-256 digest and packages the runtime, collector, app and notices. Verification installs into an isolated directory, compares the files, runs the native interface checks there and tests uninstall. The setup executable and its SHA-256 file are written to `dist/`. Keep the archive and other build output out of source control.

See [Windows signing](signing.md) and the [code signing policy](code-signing-policy.md). To trigger update alerts, publish a stable [GitHub release](https://github.com/Shudufhadzo/OpenToken/releases) marked latest with tag `vX.Y.Z` and an uploaded, nonempty `OpenToken-Setup-X.Y.Z-x64.exe`. Increment the app version and keep the package, Windows and editor versions aligned. A source push, draft, pre-release or checksum alone does not trigger an alert.

By default the Windows app reads release metadata anonymously at launch and every 12 hours, independently of GitHub activity tracking. Setup can disable checks and saves this choice to the current user's `Software\OpenToken\CheckForUpdates` registry value. Windows can suppress notifications. The banner remains available on both surfaces while the release is current. The app remembers the last version submitted to Windows in `%LOCALAPPDATA%\OpenToken\notified-version`. The link targets the project release page. OpenToken never downloads or runs the update automatically.

## Editor integrations

Run `npm run build` to build the Codex plugin and VS Code extension locally. The Windows app offers the reset and efficiency charts. The editor panels cover everyday usage, task reviews, and GitHub activity.

### Codex

```powershell
codex plugin marketplace add ./dist/codex
codex plugin add open-token@opentoken-local
```

Reload Codex and open OpenToken where the client supports plugin panels. The generated plugin uses paths from your current checkout. Rebuild and register it again if you move the folder.

### VS Code

```powershell
code --install-extension ./dist/open-token-0.9.0.vsix
```

Select OpenToken in the Activity Bar. To log finished work, run **OpenToken: Record Completed Task** in the Command Palette.

## Account tracking

OpenToken uses the installed [Codex app server](https://developers.openai.com/codex/app-server/) over standard input and output. It calls `account/rateLimits/read` and `account/usage/read` through your existing sign-in. This makes network requests for account statistics. It does not open a model turn, read credential files, send prompts or consume reset credits. The account reading stays in memory for up to a minute. Custom OpenToken data roots and non-default Codex session paths use local records only.

The default report and the Codex source use account-wide daily buckets, keyed by the date supplied by Codex. A reported day always wins, even when smaller than the local count. Codex supplies no intra-day freshness marker. If today is absent, OpenToken estimates today from deduplicated Codex sessions in the selected time zone, matching the current account when its identifier is available. Imports, future records and other known accounts cannot inflate this estimate. Without an account identifier the estimate requires a single local identity for today.

Historical gaps stay empty, including while the account syncs or is offline. The displayed total sums only available dates. `totals.tokens`, `dailySummary.tokens` and `daily[].tokens` can be null. `tokenUsage` reports scope and coverage and `daily[].tokenSource` identifies each reading. A project, repository, engineer or different source selects a local report. In every report, `localTokens` is the denominator for local input, output, prices, models and task attribution. Never sum it with the account figure. Lifetime and peak values come directly from Codex.

The gauge shows the window with the least capacity left and, if present, the second window. The daily share divides percentage points left by the days remaining when at least one day remains. This is a pacing guide. Only the provider knows the actual allowance. The time bar shows the fraction of the window remaining. Reset times use the device clock. Account activity uses dates reported by Codex. Project totals use the selected local time zone. Session access, retained history, devices and day boundaries can differ.

Choose **Sources → Connect GitHub** after signing in to github.com with GitHub CLI. The command-line equivalents are `npm run opentoken -- link-github` and `npm run opentoken -- unlink-github`. OpenToken stores the account ID and login, leaving credentials with GitHub CLI. It checks the identity on each GitHub sync. If the active CLI account changes, switch back or explicitly reconnect. Disconnect stops GitHub sync and restores the offline display name.

Linking groups local Codex history and imported entries using the default local labels or matching login under that login. Other named contributors stay separate. Older repository lists stay on disk for compatibility. Connecting retires that list and uses the authenticated account across accessible projects. Disconnecting does not turn old lists back on.

The [GitHub user connection](https://docs.github.com/en/graphql/reference/users#user) supplies authored PRs sorted by last update. The merge date determines the reporting period, even when someone else pressed Merge. Median time to merge uses elapsed time from opening to merge, including waiting time. [GitHub account events](https://docs.github.com/en/rest/activity/events#list-events-performed-by-a-user) supply branch pushes. This feed can lag and is limited to the last 30 days and 300 events of all types. A 90-day view can therefore have much less push history. Check Sources for access failures and partial results.

## Import usage from another tool

Use the same source and task ID to attach calls and completions to the same task. Give each event a stable ID so retries do not create duplicates. A tool can record a completion even when it cannot report token counts.

```json
[
  {"source":"My editor","id":"call-001","taskId":"checkout-17","type":"usage","at":"2026-12-07T09:00:00Z","engineer":"my-login","repository":"owner/repo","model":"gpt-6.2-sol","input":42000,"cached":31000,"output":650},
  {"source":"My editor","id":"done-001","taskId":"checkout-17","type":"completed","at":"2026-12-07T09:15:00Z","engineer":"my-login","repository":"owner/repo","title":"Fix checkout retries"}
]
```

```powershell
npm run opentoken -- import ./events.json
npm run opentoken -- complete "Fix checkout retries" owner/repo checkout-18 "My editor"
npm run opentoken -- summary 7
```

OpenToken can also import OpenTelemetry trace JSON. It reads `gen_ai.usage.input_tokens`, `gen_ai.usage.output_tokens`, cache read and write token fields, and the response or request model. Add `opentoken.task.id`, `opentoken.source`, `opentoken.engineer`, and `opentoken.repository` span attributes to link the usage to work. Record the corresponding completion separately. If OpenToken already reads a Codex request locally, leave that request out of other imports to avoid counting it twice.

## How the numbers work

OpenToken reads both active `.jsonl` and older `.jsonl.zst` sessions. The default Codex folder includes `sessions` and `archived_sessions`. Set `includeArchived` to `false` in OpenToken settings to omit archived threads. A custom `codexRoot` stays within the chosen folder. The reader streams Zstandard archives, deduplicates matching response IDs and keeps the original archives intact. Use Node 24 or [a version with Zstandard support](https://nodejs.org/api/zlib.html#zlibcreatezstddecompressoptions) for compressed history. The first long-range scan builds a local index. Subsequent reads use unchanged metadata. The Windows collector shuts down after two idle minutes.

- **Run time** combines the elapsed intervals of timed parent Codex turns completed in the selection. Simultaneous intervals count once. The rate divides those completions by the combined hours. A turn that started earlier contributes its full elapsed duration, including any waiting. Median turn time and first-token latency use reported timings. These measure Codex activity, not a person's hours.
- **Actions** count command results, tool calls and patch operations. A nonzero command exit can be expected. File edits count file entries in successful patches, including repeated edits. The index omits command text, patches, prompts and tool results. Reasoning tokens are a subset of reported output. Interrupted work retains its usage and is excluded from completions.
- **GitHub** uses a separate query for up to 20 recently updated open PRs. The account count can be larger. Filtered queues only cover fetched rows. Failed checks and change requests sort first. Missing checks are excluded from the pass rate. The 30-day contribution figures are account-wide and disappear under project filters. Files, commits, additions and deletions sum available merged PR details, so a file changed in two PRs counts twice.

- **Completed work.** A Codex turn is one editor task. A PR can include many tasks. OpenToken keeps these counts separate. Comparing them with review outcomes gives context for interpreting usage. See [the SPACE framework](https://www.microsoft.com/en-us/research/publication/the-space-of-developer-productivity-theres-more-to-it-than-you-think/) and [DORA’s guidance on delivery metrics](https://dora.dev/guides/dora-metrics/).
- **What changed.** The 7, 30 and 90 day views compare the last 3, 7 and 28 complete calendar days respectively with the preceding equally long period, in the configured time zone. The main totals include today. Missing prices show a dash. Days with no records contribute no completions. A gap in recording can therefore look like inactivity.
- **Project mix and reviews.** The Windows overview ranks projects by tokens alongside completed tasks. The editor ring uses completed tasks when available. Review coverage measures the share of tokens with a manual assessment. The shortcut opens the unreviewed completed task with the most tokens in the selection. Only saving a review changes its assessment.
- **Responsiveness.** The first view can display local data while GitHub syncs. Filters can reuse the most recent local scan for 30 seconds. GitHub results are cached for up to three minutes. Refresh requests a new scan and sync.

- **Tokens and cost.** Total tokens include input and output. Cached input is part of input. OpenToken uses a supplied cost or estimates it from model prices. Average cost per million uses only tokens with a known price.
- **Tokens and cost per task.** These use recorded usage in the selected date range up to completion. Each task contributes to the date it finished. Overview shows the median and P90. Trends shows the average. An asterisk marks partial cost coverage on a task.
- **GitHub and engineer output.** OpenToken reports completed editor turns, merged pull requests, and branch pushes separately. Connecting GitHub groups your editor work with your account. A project or engineer filter applies to the report. The High benchmark still uses all eligible engineers within the selected project, source and period. Merge cost uses confirmed links and recorded usage up to the merge, including earlier usage from up to 90 days of available history. The average includes pull requests whose linked usage was fully priced.
- **Resets.** OpenToken groups locally recorded Codex activity by observed account and allowance window. The allowance percentage comes from the account snapshot. Project filters change the local usage figures. Changes in the reported schedule can indicate a new window, and some tokens may fall outside the windows OpenToken can identify.
- **Efficiency.** High is a reasoning setting. OpenToken estimates the cost per million tokens from recorded High-effort work for each model. It combines those benchmarks in proportion to each engineer's priced usage. A price comparison needs five priced High turns for a model, and a throughput comparison needs three completed High turns. Profiles need one million comparable tokens, at least 80% coverage, and three expected completions. Efficient usage costs more than 10% below High while reaching at least 75% of expected completions. Usage more than 10% above High is classified as Power usage at that throughput and Potential waste below it. Task reviews are separate.

Settings and derived data live under `~/.open-token` by default. Set `OPENTOKEN_HOME` to use another folder. Optional settings in `settings.json` include `codexRoot` and `rates`. A `rates` entry is keyed by a lowercase model ID and supplies USD prices per million tokens as `[input, cached input, output, optional cache write]`. The built-in prices are a snapshot of standard API rates, including long-context rates for supported models and the default 30-minute cache-write rate. [OpenAI model prices](https://developers.openai.com/api/docs/pricing)

## Checks

- `npm test` checks data imports, task metrics, and cost estimates.
- `node scripts/tray.mjs --verify` builds and checks the Windows dashboard and notification-area popup. Run it in a Windows desktop session.
- `node scripts/check.mjs` checks the editor packages and browser preview. It can use Chrome, Edge, or a Chromium path supplied in `OPENTOKEN_BROWSER`.

## Projects that informed OpenToken

[CodexBar](https://github.com/steipete/CodexBar), [Apache DevLake](https://github.com/apache/devlake), [engmetrics-ai](https://github.com/engmetrics-ai/engmetrics-ai), [aiusage](https://github.com/juliantanx/aiusage), [Token Monitor](https://github.com/Javis603/token-monitor), and [OpenLIT](https://github.com/openlit/openlit).
