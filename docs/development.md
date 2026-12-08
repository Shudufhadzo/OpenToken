# Using and developing OpenToken

See the [README](../README.md) for the Windows setup. Run `npm run dev` for a browser preview at [localhost:4317](http://127.0.0.1:4317/).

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
code --install-extension ./dist/open-token-0.1.0.vsix
```

Select OpenToken in the Activity Bar. To log finished work, run **OpenToken: Record Completed Task** in the Command Palette.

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

- **Tokens and cost.** Total tokens include input and output. Cached input is part of input. OpenToken uses a supplied cost or estimates it from model prices. Average cost per million uses only tokens with a known price.
- **Tokens and cost per task.** These use recorded usage in the selected date range up to completion. Each task contributes to the date it finished. The overall value averages eligible tasks across the whole selection.
- **GitHub and engineer output.** OpenToken reports completed editor turns, merged pull requests, and branch pushes separately. Set your GitHub login as your name in **Sources** to group your editor work with GitHub activity. Merge cost uses confirmed links and recorded usage up to the merge, including earlier usage from up to 90 days of available history. The average includes pull requests whose linked usage was fully priced.
- **Resets.** OpenToken groups locally recorded Codex activity by observed account and allowance window. The allowance percentage comes from the account snapshot. Project filters change the local usage figures. Changes in the reported schedule can indicate a new window, and some tokens may fall outside the windows OpenToken can identify.
- **Efficiency.** High is a reasoning setting. OpenToken estimates the cost per million tokens from recorded High-effort work for each model. It combines those benchmarks in proportion to each engineer's priced usage. A price comparison needs five priced High turns for a model, and a throughput comparison needs three completed High turns. Profiles need one million comparable tokens, at least 80% coverage, and three expected completions. Efficient usage costs more than 10% below High while reaching at least 75% of expected completions. Usage more than 10% above High is classified as Power usage at that throughput and Potential waste below it. Task reviews are separate.

Settings and derived data live under `~/.open-token` by default. Set `OPENTOKEN_HOME` to use another folder. Optional settings in `settings.json` include `codexRoot` and `rates`. A `rates` entry is keyed by a lowercase model ID and supplies USD prices per million tokens as `[input, cached input, output, optional cache write]`. The built-in prices are a snapshot of standard API rates, including long-context rates for supported models and the default 30-minute cache-write rate. [OpenAI model prices](https://developers.openai.com/api/docs/pricing)

## Checks

- `npm test` checks data imports, task metrics, and cost estimates.
- `node scripts/tray.mjs --verify` builds and checks the Windows dashboard and notification-area popup. Run it in a Windows desktop session.
- `node scripts/check.mjs` checks the editor packages and browser preview. It can use Chrome, Edge, or a Chromium path supplied in `OPENTOKEN_BROWSER`.

## Projects that informed OpenToken

[CodexBar](https://github.com/steipete/CodexBar), [Apache DevLake](https://github.com/apache/devlake), [engmetrics-ai](https://github.com/engmetrics-ai/engmetrics-ai), [aiusage](https://github.com/juliantanx/aiusage), [Token Monitor](https://github.com/Javis603/token-monitor), and [OpenLIT](https://github.com/openlit/openlit).
