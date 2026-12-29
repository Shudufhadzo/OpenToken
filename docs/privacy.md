# OpenToken privacy policy

OpenToken displays coding activity in a Windows app and editor panels. It has no OpenToken analytics server or advertising service.

## On your computer

OpenToken reads local Codex sessions, including archived sessions by default. It indexes usage and timing, model names, workspace and repository labels, branches, session and task identifiers, tool counts, and allowance observations. The index does not store prompts, command text, tool output or patches. Imports can include titles, repository names, engineer names and usage data. Reviews can include your titles, assessments and pull request links.

Settings, imports, reviews and the activity index are kept in `~/.open-token` or your chosen `OPENTOKEN_HOME`. OpenToken retains account readings in memory briefly. The Windows app stores the last notified version in `%LOCALAPPDATA%\OpenToken`. Windows keeps the update preference and optional startup setting in the current user's registry. Editor panels receive dashboard data through their host application.

## Network connections

| Feature | What happens | Your controls |
| --- | --- | --- |
| Codex statistics | OpenToken asks the installed Codex CLI for your account's reported token usage and limits. The CLI contacts OpenAI using its existing sign-in. The request sends no local session history or prompts. | Sign out of Codex or use a separate local data root for local-only analytics. |
| GitHub activity | GitHub CLI requests account, pull request, contribution and push information for the account or repositories you choose. The queries include login or repository identifiers. | Disconnect in **Sources** or remove configured repositories. |
| Windows release checks | The Windows app requests the latest public OpenToken release from GitHub on startup and every 12 hours. GitHub sees ordinary connection information, including IP address and an OpenToken user agent. The request contains no login credentials, local activity or device identifier. | Clear the update option in Setup. Run Setup again to change your choice. Opening the release page uses your browser. |

SignPath is a proposed build-time service. The installed app does not send activity to SignPath. Windows may independently check downloaded files and publisher certificates according to your security settings.

Provider policies apply to their services. See [OpenAI](https://openai.com/policies/privacy-policy/), [GitHub](https://docs.github.com/en/site-policy/privacy-policies/github-general-privacy-statement), [Microsoft](https://www.microsoft.com/en-us/privacy/privacystatement) and [SignPath](https://about.signpath.io/privacy-policy).

## Removing data

Uninstalling the Windows app leaves local settings and reviews available for future installations. To remove OpenToken records, exit the app and editor integrations, back up any reviews you need, and remove only the OpenToken data and notification folders you used. Leave original Codex sessions and other applications' data in place. For questions, use the [project issue tracker](https://github.com/Shudufhadzo/OpenToken/issues) without posting private logs, account details or credentials.
