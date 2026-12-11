# OpenToken

See how much AI coding uses, where the tokens go, and what gets finished. OpenToken is a Windows app for tracking AI usage and GitHub work. Open the full dashboard from Start, or click the green OpenToken icon by the clock for a quick look.

![OpenToken productivity dashboard with sample editor tasks and GitHub activity](docs/images/productivity.png)

## What you can see

- **Completed work** by day and project. Compare adjacent periods, inspect a day, or select an engineer to follow their work.
- **Review coverage** with a shortcut to the largest completed task still awaiting a review.
- **Usage and cost** by day, project, or coding tool. See total tokens, tokens per task, and estimated cost per task.
- **Tokens between resets** for the Codex allowance windows OpenToken has seen. Select a bar to see the projects and completed turns in that window.
- **Cost and output by engineer** with charts that compare recent usage against the same models running at High reasoning effort.
- **GitHub activity** for the account you connect, including authored PRs, time to merge and recent branch pushes. Link a completed task to a pull request to include its tokens and estimated cost in the merge report.

OpenToken reads Codex activity from this computer. It can also record tasks from VS Code and import usage that other tools make available. For Codex, one completed turn counts as one task. A feature that takes several turns can count as several tasks.

Costs are estimates based on published model prices. Reset charts use local records and can have gaps. You decide which tasks were useful or wasteful when you review them.

## Get started on Windows

Build from this repository with [Node.js 22 or newer](https://nodejs.org/en/download), the [.NET 8 SDK](https://dotnet.microsoft.com/en-us/download/dotnet/8.0), and the [Visual Studio tools for Windows app development](https://learn.microsoft.com/en-us/windows/apps/get-started/start-here). Then open PowerShell at the root of the repository and run:

```powershell
npm ci
dotnet restore tray/OpenToken.csproj --runtime win-x64
npm run build:tray
.\scripts\install-tray.ps1
```

Open **OpenToken** from Start. To find the compact popup, look by the Windows clock or under its up arrow. Closing the dashboard leaves the tray icon available.

For GitHub tracking, install the [GitHub command-line tool](https://cli.github.com/), sign in with `gh auth login`, and select **Connect GitHub** in **Sources**. OpenToken uses your GitHub login for local work and finds your pull requests across accessible projects. Filter by project when you want a closer look. It keeps its settings, reviews, and imported usage on your computer.

## More

- [Editor setup, data imports, and how the numbers are calculated](docs/development.md)
- [Report a problem or suggest an improvement](https://github.com/Shudufhadzo/OpenToken/issues)
- [Follow the project on X](https://x.com/ShudufhadzoRSA)

OpenToken is available under the [MIT License](LICENSE).
