# OpenToken

OpenToken shows how much Codex capacity you have left, where your tokens went and what got done. Open the Windows dashboard from Start for the week, or click the green icon by the clock for today.

**[Download OpenToken 0.8.0 for Windows (x64)](https://github.com/Shudufhadzo/OpenToken/releases/download/v0.8.0/OpenToken-Setup-0.8.0-x64.exe)** · [Release notes and checksum](https://github.com/Shudufhadzo/OpenToken/releases/tag/v0.8.0)

![OpenToken productivity dashboard with sample editor tasks and GitHub activity](docs/images/productivity.png)

## Dashboard and tray

- **Overview** switches between tokens and completed tasks. Choose Today for an hourly view, or 7, 30 or 90 days for a daily view. Select a project to filter local work.
- **Codex** shows the remaining allowance, reset countdown, lifetime tokens, streak and activity calendar from your signed-in account. Local cards show completion pace, typical runtime, time to first token, interruptions, file edits and command results.
- **GitHub** brings open pull requests and failed checks to the front. It shows merged changes for the selected dates and contributions over the last 30 days.
- **Tasks** sorts by tokens or time. Jump straight to interrupted work, failed actions or tasks awaiting review.

<img src="docs/images/tray.png" width="360" alt="OpenToken compact Windows popup with sample usage and reset gauge">

## Dig deeper

- **Completed work** by day and project. Compare adjacent periods, inspect a day, or select an engineer to follow their work.
- **Review coverage** with a shortcut to the largest completed task still awaiting a review.
- **Usage and cost** by day, project, or coding tool. See total tokens, tokens per task, and estimated cost per task.
- **Token mix and model share** with daily bars for cached input, other input and output. Compare each model's share of usage with its estimated cost and pricing coverage.
- **Task sizes** with a histogram, median, 90th percentile and largest task. Compare the number of tasks in each range with their share of completed-task tokens.
- **Tokens between resets** for the Codex allowance windows OpenToken has seen. Select a bar to see the projects and completed turns in that window.
- **Cost and output by engineer** with charts that compare recent usage against the same models running at High reasoning effort.
- **GitHub activity** for the account you connect, including authored PRs, time to merge and recent branch pushes. Link a completed task to a pull request to include its tokens and estimated cost in the merge report.

OpenToken reads Codex sessions on this computer. The signed-in Codex CLI supplies account totals and limits when available. They stay separate from local totals and project filters. Without a live reading the gauge can show a dated local observation until its reset. OpenToken never converts a percentage into a token balance.

OpenToken can also record tasks from VS Code and import usage from other tools. One completed parent Codex turn counts as one task. A feature that takes several turns can count as several tasks.

Costs are estimates based on published model prices. Reset charts use local records and can have gaps. You decide which tasks were useful or wasteful when you review them.

## Explore usage

Open **Insights → Usage** in Windows or **Usage** in the editor. Select a day or use the left and right arrow keys on the chart to see exact counts. The cache percentage divides reported cache reads by all input tokens. Other input includes cache writes and any input without a reported cache read.

The model chart includes all recorded usage in the selection, including unfinished work. Partial cost estimates include only priced tokens. The histogram counts completed tasks with recorded tokens in the selected period, up to completion. Its ranges adjust to the median task size. The 90th percentile is the smallest token count that covers at least 90% of those tasks.

## Get started on Windows

Download the installer above and run it on Windows 10 version 2004 or later, or Windows 11. The installer includes Node.js, .NET and the Windows App SDK. It installs for your Windows user and keeps your OpenToken settings and reviews. If you have an older copy running, exit OpenToken from **Sources** before updating.

Open **OpenToken** from Start. To find the compact popup, look by the Windows clock or under its up arrow. Closing the dashboard leaves the tray icon available.

For live limits, sign in to the Codex CLI. For GitHub tracking, install the [GitHub command-line tool](https://cli.github.com/), sign in with `gh auth login`, and select **Connect GitHub** in **Sources**. OpenToken uses your GitHub login for local work and finds your pull requests across accessible projects. Filter by project when you want a closer look.

### Build from source

Build from this repository with [Node.js 24 LTS](https://nodejs.org/en/download), the [.NET 8 SDK](https://dotnet.microsoft.com/en-us/download/dotnet/8.0), and the [Visual Studio tools for Windows app development](https://learn.microsoft.com/en-us/windows/apps/get-started/start-here). Run these commands in PowerShell at the root of the repository.

```powershell
npm ci
dotnet restore tray/OpenToken.csproj --runtime win-x64
npm run build:tray
.\scripts\install-tray.ps1
```

## More

- [Editor setup, data imports, and how the numbers are calculated](docs/development.md)
- [Report a problem or suggest an improvement](https://github.com/Shudufhadzo/OpenToken/issues)
- [Follow the project on X](https://x.com/ShudufhadzoRSA)

OpenToken is available under the [MIT License](LICENSE).
