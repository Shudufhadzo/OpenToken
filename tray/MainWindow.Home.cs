using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Automation;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Media;
using Windows.System;

namespace OpenToken;

public sealed partial class MainWindow
{
    private static readonly (string Key, string Label, string Glyph)[] Pages =
    [
        ("overview", "Overview", "\uE80F"), ("codex", "Codex", "\uE756"), ("github", "GitHub", "\uE8A5"),
        ("tasks", "Tasks", "\uE9D5"), ("engineers", "Projects", "\uE8B7"), ("trends", "Trends", "\uE9D2"),
        ("insights", "Insights", "\uE9D9"), ("sources", "Sources", "\uE713")
    ];
    private int selectedDays = 7;
    private bool showFilters;
    private Microsoft.UI.Dispatching.DispatcherQueueTimer? refreshTimer;
    private Grid? keyFigures;
    private StackPanel? projectList;
    private long tipExpires;

    internal void UpdateTip(AccountReport? account)
    {
        var now = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        var limit = account?.Windows.Where(w => w.End > now).MaxBy(w => w.Used);
        if (limit is null) { tray?.SetTip("OpenToken"); return; }
        var seen = DateTimeOffset.FromUnixTimeMilliseconds(limit.At).ToLocalTime();
        var reset = DateTimeOffset.FromUnixTimeMilliseconds(limit.End).ToLocalTime();
        var left = account?.Blocked == true ? "Blocked" : $"{100 - limit.Used:0.#}% left";
        tray?.SetTip($"OpenToken  ·  {WindowName(limit.Minutes)}  ·  {left}\nReset {reset:ddd HH:mm}  ·  Seen {seen:ddd HH:mm}");
        tipExpires = limit.End;
    }

    private void ConfigureNavigation()
    {
        selectedDays = compact ? 1 : 7;
        var menu = new MenuFlyout();
        foreach (var (id, title, glyph) in Pages)
        {
            if (id is "tasks" or "sources") Navigation.Children.Add(new Border { Height = 1, Background = Edge, Margin = new Thickness(5, 12, 5, 12) });
            var link = ActionButton(title, Across(13, SymbolIcon(glyph, Muted, 16), Type(title, 14, Paper, true)), () => Navigate(id));
            link.Tag = id;
            link.Padding = new Thickness(13, 11, 6, 11);
            Navigation.Children.Add(link);
            var command = new MenuFlyoutItem { Text = title, Icon = new FontIcon { Glyph = glyph } };
            command.Click += (_, _) => Navigate(id);
            menu.Items.Add(command);
        }
        MenuButton.Flyout = menu;
        BrandMark.Visibility = compact ? Visibility.Visible : Visibility.Collapsed;
        if (compact) { PageTitle.FontSize = 16; Page.Padding = new Thickness(13, 10, 9, 9); }
        foreach (var days in new[] { 1, 7, 30, 90 })
        {
            var caption = days == 1 ? "Today" : $"{days}D";
            var item = ActionButton(caption, Type(caption, 12, Muted, true), () => SelectPeriod(days));
            item.Padding = new Thickness(compact ? 7 : 10, 5, compact ? 7 : 10, 5);
            item.Tag = days;
            Dates.Children.Add(item);
        }
    }

    private void SelectPeriod(int days)
    {
        if (days == selectedDays) return;
        selectedDays = days;
        UpdateNavigation();
        Scroller.ChangeView(null, 0, null, true);
        ApplyFilters();
    }

    private void ToggleFilters(object sender, RoutedEventArgs args)
    {
        showFilters = !showFilters;
        UpdateNavigation();
    }

    private void ClearFilters(object sender, RoutedEventArgs args)
    {
        changingFilters = true;
        ProjectBox.SelectedIndex = PersonBox.SelectedIndex = SourceBox.SelectedIndex = 0;
        changingFilters = false;
        showFilters = false;
        UpdateNavigation();
        ApplyFilters();
    }

    private void UpdateNavigation()
    {
        var overview = section == "overview";
        var sources = section == "sources";
        var filtered = Choice(ProjectBox) + Choice(PersonBox) + Choice(SourceBox) != "";
        PageTitle.Text = compact && overview ? "OpenToken" : Pages.First(p => p.Key == section).Label;
        BrandMark.Visibility = compact && overview ? Visibility.Visible : Visibility.Collapsed;
        if (data != null) DatesLabel.Text = data.Daily.Length == 1 ? ShortDate(data.Dates[^1])
            : $"{ShortDate(data.Dates[0])} – {ShortDate(data.Dates[^1])}";
        Filters.Visibility = showFilters && !sources ? Visibility.Visible : Visibility.Collapsed;
        FilterButton.Background = filtered || showFilters ? Selected : Blank;
        FilterButton.Foreground = filtered || showFilters ? Mint : Paper;
        FilterButton.Visibility = Dates.Visibility = sources ? Visibility.Collapsed : Visibility.Visible;
        foreach (var button in Navigation.Children.OfType<Button>())
        {
            var on = (string)button.Tag == section;
            button.Background = on ? Selected : Blank;
            var content = (StackPanel)button.Content;
            ((FontIcon)content.Children[0]).Foreground = on ? Mint : Muted;
            ((TextBlock)content.Children[1]).Foreground = on ? Mint : Paper;
        }
        foreach (var item in Dates.Children.OfType<Button>())
        {
            var value = (int)item.Tag;
            item.Visibility = compact && value > 7 && overview && value != selectedDays ? Visibility.Collapsed : Visibility.Visible;
            item.Background = value == selectedDays ? Ink(51, 70, 82) : Blank;
            ((TextBlock)item.Content).Foreground = value == selectedDays ? Paper : Muted;
        }
    }

    private void StartLiveRefresh()
    {
        if (verifying) return;
        refreshTimer = DispatcherQueue.CreateTimer();
        refreshTimer.Interval = TimeSpan.FromSeconds(30);
        refreshTimer.Tick += (_, _) =>
        {
            if (tipExpires > 0 && tipExpires <= DateTimeOffset.UtcNow.ToUnixTimeMilliseconds())
            {
                tray?.SetTip("OpenToken");
                tipExpires = 0;
            }
            if (closing || !AppWindow.IsVisible || !CanAutoRefresh || !RefreshButton.IsEnabled ||
                AppWindow.Presenter is Microsoft.UI.Windowing.OverlappedPresenter { State: Microsoft.UI.Windowing.OverlappedPresenterState.Minimized }) return;
            if (data is null || dataInvalidated || DateTimeOffset.Now - data.GeneratedAt >= TimeSpan.FromMinutes(1))
                _ = RefreshAsync();
        };
        refreshTimer.Start();
    }

    private FrameworkElement Heading(string title, string page, string? extra = null)
    {
        if (page == section) return Type(title, 15, Paper, true);
        var label = extra != null ? Across(8, Type(title, 15, Paper, true), Type(extra, 12, Muted)) : (FrameworkElement)Type(title, 15, Paper, true);
        return ActionButton($"View {title}", Split(label, SymbolIcon("\uE76C", Muted, 12)), () => Navigate(page), 1);
    }

    private FrameworkElement Figure(string glyph, string title, string value, string note, Brush accent, string page, string description, double[]? series = null)
    {
        var head = Across(8, SymbolIcon(glyph, accent, 14), Type(title, 13, Muted, true));
        FrameworkElement number = Type(value, 27, Paper, true);
        if (series is { Length: > 1 } && series.Max() > 0 && wideDashboard)
        {
            var bars = series.Chunk((int)Math.Ceiling(series.Length / 10d)).Select(chunk => chunk.Sum()).ToArray();
            var plot = Across(3);
            var max = bars.Max();
            foreach (var item in bars) plot.Children.Add(new Border { Background = item > 0 ? accent : Edge, Width = 4,
                Height = Math.Max(2, 23 * item / max), VerticalAlignment = VerticalAlignment.Bottom, CornerRadius = new CornerRadius(2) });
            number = Split(number, plot);
        }
        var body = Stack(3, head, number, Type(note, 12, accent));
        var button = ActionButton($"{title}, {value}, {note}", Tile(body, 14), () =>
        {
            if (page == "tasks") SelectTaskOrder("completed");
            if (page == "insights") OpenUsage();
            else Navigate(page);
        });
        ToolTipService.SetToolTip(button, description);
        return button;
    }

    private static StackPanel NumberPair(string label, string value, Brush? color = null, int size = 21) =>
        Stack(2, Type(label, 12, Muted), Type(value, size, color ?? Paper, true));

    private void RenderHome(Dashboard report)
    {
        Home.Children.Clear();
        Home.Spacing = compact ? 9 : 14;
        var activity = report.Activity;
        var git = report.Github;
        var taskCount = Compact(report.Completed);
        var typical = Short(report.TaskSizes.Median);
        var median = Duration(activity.MedianMs);
        var personal = report.Account;
        var streak = personal?.Streak;
        var connected = HasDelivery(report) && Choice(SourceBox) is "" or "GitHub";
        var busy = report.GithubPending;
        var missing = busy || (report.GithubPartial && !git.Current && report.Delivery.Length == 0);
        var completed = report.Insights.ActiveDays;
        if (compact)
        {
            Home.Children.Add(Capacity(report, true));
            Home.Children.Add(TokenPanel(report, true));
            keyFigures = Cells(3, NumberPair("Tasks done", taskCount, Mint),
                activity.MedianMs is not null ? NumberPair("Median turn", median) : NumberPair("File edits", Short(activity.FileEdits)),
                report.TaskSizes.Count > 0 ? NumberPair("Tokens / task", typical, Sky) :
                    NumberPair("Commands", Short(activity.Commands), Sky));
            Home.Children.Add(Tile(keyFigures, 13));
            var quick = Stack(9);
            if (connected)
            {
                var queue = git.Attention > 0 ? $"{git.Attention} flagged" : $"{git.Open} open";
                var gitValue = missing ? "—" : $"{queue}   ·   {report.Merged} merged";
                quick.Children.Add(ActionButton("Open GitHub activity", Split(Across(9, SymbolIcon("\uE8A5", Lilac), Type("GitHub", 14, Paper, true)),
                    Across(10, Type(gitValue, 13, git.Attention > 0 ? Coral : Lilac, true), SymbolIcon("\uE76C", Muted, 11))), () => Navigate("github"), 3));
            }
            quick.Children.Add(ActionButton("Open Codex activity", Split(Across(9, SymbolIcon("\uE756", Sky), Type("Codex", 14, Paper, true)),
                Across(10, Type(activity.TurnsPerHour is double pace ? $"{pace:0.#} turns/h" :
                    streak is int days ? $"{days}d streak" : $"{Compact(activity.FileEdits)} edits", 13, Sky, true), SymbolIcon("\uE76C", Muted, 11))), () => Navigate("codex"), 3));
            Home.Children.Add(Tile(quick, 11));
            var jump = ActionButton("Open full dashboard", Across(8, Type("Open dashboard", 14, Mint, true), SymbolIcon("\uE8A7", Mint, 13)), () => app.OpenDashboard(), 9);
            jump.HorizontalContentAlignment = HorizontalAlignment.Center;
            jump.Background = Selected;
            Home.Children.Add(jump);
            return;
        }
        Home.Children.Add(Columns(TokenPanel(report, false), Capacity(report, false), 1.54));
        string active = activity.TurnsPerHour is double throughput ? $"{throughput:0.#} turns / run hour" :
            report.Daily.Length > 1 ? $"{completed} active days" : $"{activity.Interrupted} interrupted";
        keyFigures = Cells(wideDashboard ? 4 : 2,
            Figure("\uE73E", "Tasks done", taskCount, active, Mint, "tasks", "Completed editor tasks. Codex pace uses timed turns with overlapping intervals counted once.",
                report.Daily.Length > 1 ? report.Daily.Select(d => (double)d.Completed).ToArray() : activity.Hours.Select(h => (double)h.Completed).ToArray()),
            activity.MedianMs is not null
                ? Figure("\uE916", "Median turn", median, activity.FirstMs is null ? $"{Short(activity.Timed)} timed" : $"{Duration(activity.FirstMs)} first token", Sky, "codex",
                    $"Median elapsed time · {activity.Timed} timed Codex turns")
                : Figure("\uE916", "File edits", Short(activity.FileEdits), $"{Short(activity.Commands)} commands", Sky, "codex",
                    "File entries in successful patches, including repeated edits"),
            report.TaskSizes.Count > 0
                ? Figure("\uE8F1", "Tokens / task", typical, $"{Short(report.TaskSizes.P90)} at P90", Lilac, "insights",
                    "Median and 90th percentile through completion. Open usage details.")
                : Figure("\uE8F1", "Local output", Short(report.Totals.Output), $"{Short(report.Totals.Input)} input", Lilac, "insights",
                    "Output and input across all recorded activity"),
            streak is int run
                ? Figure("\uE945", "Codex streak", $"{run}d", $"{Short(personal?.Best)}d best", OutputAccent, "codex", "Account-wide streak and daily activity")
                : Figure("\uE9D2", "Cache hits", Percent(report.Totals.Cached, report.Totals.Input), $"{Short(report.Totals.Cached)} cached", OutputAccent, "insights", "Share of input served from cache"));
        Home.Children.Add(keyFigures);
        Home.Children.Add(Columns(ProjectPanel(report), connected ? GithubPanel(report) : WorkPanel(report), 1.24));
        if (personal?.Daily.Length > 0)
            Home.Children.Add(connected ? Columns(WorkPanel(report), HistoryPanel(personal), 1.24) : HistoryPanel(personal));
        else if (connected) Home.Children.Add(WorkPanel(report));
    }

    private FrameworkElement ProjectPanel(Dashboard report)
    {
        var projects = report.Projects.Where(project => project.Tokens > 0 || project.Completed > 0).ToArray();
        var body = Stack(12, Heading("Local projects", "engineers", Short(projects.Length)));
        projectList = Stack(4);
        body.Children.Add(projectList);
        if (projects.Length == 0) projectList.Children.Add(Type("No local activity", 13, Muted));
        foreach (var (p, i) in projects.Take(4).Select((p, i) => (p, i)))
        {
            var amount = Short(p.Tokens);
            var share = report.Totals.LocalTokens == 0 ? 0 : (double)p.Tokens / report.Totals.LocalTokens;
            var text = Type(p.Label.Split('/').Last(), 13, Paper, true);
            var numbers = Across(15, Type($"{Compact(p.Completed)} done", 12, Muted), Type(amount, 13, Palette[i], true));
            var row = Stack(6, Split(text, numbers), Track(share, Palette[i]));
            var button = ActionButton($"Filter by {p.Label}", row, () =>
            {
                showFilters = true;
                UpdateNavigation();
                ProjectBox.SelectedItem = ProjectBox.Items.OfType<ComboBoxItem>().First(option => (string)option.Tag == p.Id);
                Scroller.ChangeView(null, 0, null, true);
            }, 4);
            ToolTipService.SetToolTip(button, $"{p.Label} · {p.Tokens:N0} tokens · {share:P1}");
            projectList.Children.Add(button);
        }
        return Tile(body);
    }

    private FrameworkElement WorkPanel(Dashboard report)
    {
        var a = report.Activity;
        var body = Stack(13, Heading("Codex activity", "codex"));
        body.Children.Add(Cells(3, NumberPair("File edits", Short(a.FileEdits)), NumberPair("Interrupted", Short(a.Interrupted)),
            NumberPair("First token", Duration(a.FirstMs))));
        body.Children.Add(Share("Commands passed", a.Commands - a.CommandFailures, a.Commands, Mint));
        body.Children.Add(Share("Tool calls passed", a.Tools - a.ToolFailures, a.Tools, Sky));
        return Tile(body);
    }

    private static FrameworkElement Share(string label, long value, long total, Brush accent)
    {
        var part = total > 0 ? (double)value / total : 0;
        var bar = Stack(7, Split(Type(label, 13, Muted),
            Across(10, Type(total > 0 ? $"{Short(value)} / {Short(total)}" : "", 12, Muted),
                Type(Percent(value, total), 13, accent, true))), Track(part, accent));
        return Hint(bar, $"{label} · {value:N0} / {total:N0}");
    }

    private FrameworkElement GithubPanel(Dashboard report)
    {
        var g = report.Github;
        var unknown = report.GithubPending || report.GithubPartial && !g.Current && report.Delivery.Length == 0;
        var body = Stack(14, Heading(section == "github" ? "Delivery" : "GitHub", "github", report.GithubPending ? "Syncing" : report.GithubPartial ? "Partial" : null));
        body.Children.Add(Cells(3, NumberPair(g.Current ? "Open now" : "Open in range", unknown ? "—" : Short(g.Open), Lilac),
            NumberPair("Merged", unknown ? "—" : Short(report.Merged), Mint),
            NumberPair(report.GithubPushPartial ? "Pushes · partial" : "Pushes", unknown || report.GithubPushUnavailable ? "—" : Short(report.PushCount))));
        if (g.Contributions is { } c)
        {
            body.Children.Add(new Border { Height = 1, Background = Edge });
            body.Children.Add(Type("Contributions  ·  30 days", 12, Muted, true));
            body.Children.Add(Cells(3, NumberPair("Commits", Short(c.Commits)), NumberPair("PRs", Short(c.Pulls)), NumberPair("Reviews", Short(c.Reviews))));
        }
        else if (g.Detailed > 0 && section != "github") body.Children.Add(DiffSummary(g));
        if (g.Attention > 0 && section != "github")
            body.Children.Add(ActionButton("View flagged PRs", Type($"{g.Attention} need attention  →", 13, Coral, true), () => Navigate("github"), 3));
        return Tile(body);
    }

    private static FrameworkElement DiffSummary(GitReport g) => Cells(3, NumberPair("Files changed", Short(g.Files)),
        NumberPair("Added", g.Additions is null ? "—" : $"+{Short(g.Additions)}", Mint),
        NumberPair("Removed", g.Deletions is null ? "—" : $"−{Short(g.Deletions)}", Coral));

    private FrameworkElement HistoryPanel(AccountReport account)
    {
        var history = account.Daily.OrderBy(day => day.Date).ToArray();
        var header = Type("Codex account", 15, Paper, true);
        var body = Stack(12, Split(header, Type("All devices", 12, Muted)));
        body.Children.Add(Cells(3, NumberPair("Lifetime", Short(account.Lifetime), Mint),
            NumberPair("Peak day", Short(account.Peak)), NumberPair("Best streak", account.Best is int best ? $"{best}d" : "—")));
        if (history.Length > 0 && DateOnly.TryParse(history[^1].Date, out var last))
        {
            var map = history.GroupBy(day => day.Date).ToDictionary(g => g.Key, g => g.Last().Tokens);
            var first = last.AddDays(-((int)last.DayOfWeek + 6) % 7 - 19 * 7);
            var peak = Math.Max(1, history.Max(day => day.Tokens));
            var heat = new Grid { ColumnSpacing = 3, RowSpacing = 3 };
            var readout = Type("", 12, Mint);
            for (var col = 0; col < 20; col++) heat.ColumnDefinitions.Add(new ColumnDefinition());
            for (var row = 0; row < 7; row++) heat.RowDefinitions.Add(new RowDefinition { Height = new GridLength(9) });
            for (int i = 0; i < 140; i++)
            {
                var date = first.AddDays(i);
                if (date > last) break;
                var key = date.ToString("yyyy-MM-dd");
                var known = map.TryGetValue(key, out var value);
                var amount = known ? Math.Sqrt((double)value / peak) : 0;
                var fill = !known ? Blank : amount <= 0 ? Edge : Ink(66, 232, 175, (byte)(40 + 215 * amount));
                var rect = new Border { Background = fill, CornerRadius = new CornerRadius(2) };
                var note = $"{date:d MMM} · {(known ? Short(value) : "—")}";
                ToolTipService.SetToolTip(rect, note);
                rect.PointerEntered += (_, _) => readout.Text = note;
                Grid.SetColumn(rect, i / 7);
                Grid.SetRow(rect, i % 7);
                heat.Children.Add(rect);
                if (date == last) readout.Text = note;
            }
            body.Children.Add(heat);
            body.Children.Add(Split(Type($"{first:d MMM} – {last:d MMM}", 12, Muted), readout));
        }
        return Tile(body);
    }

    private void RenderCodex(Dashboard report)
    {
        FocusView.Children.Clear();
        var a = report.Activity;
        var account = report.Account;
        var limits = Capacity(report, false);
        FocusView.Children.Add(account?.Daily.Length > 0 ? Columns(HistoryPanel(account), limits, 1.5) : limits);
        if (account?.Lifetime is not null || account?.Resets is not null)
            FocusView.Children.Add(Tile(Cells(3, NumberPair("Streak", account.Streak is int days ? $"{days}d" : "—", OutputAccent),
                NumberPair("Longest turn", Duration(account.Longest * 1000d)), NumberPair("Reset credits", Short(account.Resets)))));
        var detail = Stack(14, Type("Local turns", 15, Paper, true),
            Cells(3, NumberPair("Finished", Short(a.Finished), Mint), NumberPair("Median", Duration(a.MedianMs)),
                NumberPair("Longest", Duration(report.Tasks.Where(t => t.Source == "Codex" && t.Status == "Completed").Max(t => t.DurationMs)))),
            Share("Finished", a.Finished, a.Finished + a.Interrupted, Mint),
            Split(Type("Stopped tokens", 13, Muted), Type(Short(a.StoppedTokens), 14, Coral, true)),
            Hint(Split(Type($"Run time  ·  {Duration(a.RunMs)}", 13, Muted), Type(a.TurnsPerHour is double pace ? $"{pace:0.#} turns/h" : "—", 14, Sky, true)),
                "Elapsed time for timed turns completed here. Overlapping runs count once."));
        FocusView.Children.Add(Columns(Tile(detail), WorkPanel(report)));
        var tokens = Stack(15, Type("Local token mix", 15, Paper, true),
            Share("Cached input", report.Totals.Cached, report.Totals.Input, Sky),
            Share("Reasoning / output", a.Reasoning, a.SampledOutput, Lilac),
            Share("Subagent tokens", a.ChildTokens, report.Totals.LocalTokens, OutputAccent));
        var tools = Stack(15, Type("Execution", 15, Paper, true),
            Cells(2, NumberPair("Failed commands", Short(a.CommandFailures), Coral), NumberPair("Failed calls", Short(a.ToolFailures), Coral),
                NumberPair("Compactions", Short(a.Compactions)), NumberPair("Timed turns", Short(a.Timed))));
        if (a.CommandFailures + a.ToolFailures > 0) tools.Children.Add(TaskLink("Failed actions", "errors"));
        if (a.Interrupted > 0) tokens.Children.Add(TaskLink("Interrupted tasks", "interrupted"));
        FocusView.Children.Add(Columns(Tile(tokens), Tile(tools)));
    }

    private void SelectTaskOrder(string mode)
    {
        taskLimit = 12;
        TaskOrder.SelectedItem = TaskOrder.Items.OfType<ComboBoxItem>().First(item => (string)item.Tag == mode);
    }

    private void OpenUsage()
    {
        Navigate("insights");
        // Let WinUI apply the first selector layout before selecting a different tab.
        Scroller.UpdateLayout();
        InsightTabs.SelectedItem = UsageTab;
    }

    private void OpenDeliveryHistory()
    {
        Navigate("tasks");
        if (wideDashboard) return;
        Scroller.UpdateLayout();
        DeliveryHeading.StartBringIntoView(new BringIntoViewOptions { AnimationDesired = false, VerticalAlignmentRatio = 0 });
    }

    private Button TaskLink(string label, string mode) =>
        ActionButton(label, Type($"{label}  →", 13, Mint, true), () =>
        {
            SelectTaskOrder(mode);
            Navigate("tasks");
        }, 3);

    private void RenderGithub(Dashboard report)
    {
        FocusView.Children.Clear();
        if (!HasDelivery(report) || Choice(SourceBox) is not ("" or "GitHub"))
        {
            FocusView.Children.Add(HasDelivery(report)
                ? ActionButton("Show GitHub", Tile(Type("Show GitHub  →", 15, Mint, true)), () => SourceBox.SelectedIndex = 0)
                : ActionButton("Connect GitHub", Tile(Type("Connect GitHub  →", 15, Mint, true)), () => Navigate("sources")));
            return;
        }
        var g = report.Github;
        var unknown = report.GithubPending || report.GithubPartial && !g.Current && report.Delivery.Length == 0;
        var checks = Stack(13, Type(g.QueuePartial ? "Open PRs  ·  Latest 20" : "Open PRs", 15, Paper, true));
        if (unknown) checks.Children.Add(Type(report.GithubPending ? "Syncing…" : "Queue unavailable", 13, Muted));
        else
        {
            checks.Children.Add(Cells(3, NumberPair("Flagged", Short(g.Attention), Coral),
                NumberPair("Awaiting review", Short(g.NeedsReview), OutputAccent), NumberPair("Drafts", Short(g.Drafts))));
            checks.Children.Add(Share("Checks passed", g.QueuePassed, g.QueueChecks, Mint));
            checks.Children.Add(Share("Checks reported", g.QueueChecks, g.Queue.Length, Sky));
        }
        FocusView.Children.Add(Columns(GithubPanel(report), Tile(checks)));
        if (g.Detailed > 0)
            FocusView.Children.Add(Tile(Stack(12, Split(Type("Pull requests", 15, Paper, true),
                Type($"{g.Detailed}/{report.Merged} merges detailed", 12, Muted)),
                Cells(wideDashboard ? 6 : 3, NumberPair("Files changed", Short(g.Files)),
                    NumberPair("Added", g.Additions is null ? "—" : $"+{Short(g.Additions)}", Mint),
                    NumberPair("Removed", g.Deletions is null ? "—" : $"−{Short(g.Deletions)}", Coral),
                    NumberPair("PR commits", Short(g.Commits)), NumberPair("Median merge", Duration(report.Insights.MedianMergeHours * 3600000)),
                    NumberPair("PRs opened", Short(g.Opened))))));
        if (unknown) return;
        var queue = Stack(9, Split(Type(g.Current ? "Open now" : "Open in range", 16, Paper, true),
            Type(g.QueuePartial ? "Latest 20" : g.Attention > 0 ? $"{g.Attention} flagged" : Short(g.Open), 13, g.Attention > 0 ? Coral : Muted)));
        foreach (var item in g.Queue)
        {
            if (!Uri.TryCreate(item.Url, UriKind.Absolute, out var target) || target.Scheme != "https" || target.Host != "github.com") continue;
            var age = item.UpdatedAt is { } at ? $"  ·  {at.LocalDateTime:d MMM yyyy}" : "";
            var content = Stack(4, Type(item.Title, 14, Paper, true), Type($"{item.Repository}  #{item.Number}{age}", 12, Muted));
            var color = item.Status switch { "Checks failed" or "Changes requested" => Coral, "Checks passed" => Mint, _ => Muted };
            queue.Children.Add(ActionButton($"Open {item.Title} on GitHub", Split(content, Type(item.Status + " ↗", 12, color, true)),
                async () => await Launcher.LaunchUriAsync(target), 7));
        }
        if (g.Queue.Length == 0) queue.Children.Add(Type(report.GithubPending ? "Syncing…" :
            report.GithubPartial ? "Queue unavailable" : "No matching pull requests", 13, Muted));
        FocusView.Children.Add(Tile(queue));
        FocusView.Children.Add(ActionButton("See delivery history", Tile(Type("Delivery history  →", 14, Mint, true)), OpenDeliveryHistory));
    }
}
