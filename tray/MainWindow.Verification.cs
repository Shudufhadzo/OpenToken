using Microsoft.UI.Xaml.Media.Imaging;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Windowing;
using System.Runtime.InteropServices;
using System.Text.Json;
using Windows.Graphics.Imaging;
using Windows.Storage;
using Windows.Storage.Streams;
using Windows.Graphics;

namespace OpenToken;

public sealed partial class MainWindow
{
    internal async Task VerifyAsync(string reportPath, string fixtureRoot)
    {
        Window? backdrop = null;
        try
        {
            var tray = this.tray ?? throw new InvalidOperationException("The tray verification requires a notification icon.");
            await Task.Delay(250);
            Require(tray.IsRegistered, "Windows did not register the OpenToken icon.");
            var initialBounds = tray.Bounds();
            // A real sync may outlast foreground ownership. Finish it before
            // opening the popup so the focus checks only cover UI transitions.
            await RefreshAsync();
            var live = data ?? throw new InvalidOperationException(StatusLabel.Text);
            var areaUnderPopup = GetDisplayArea().WorkArea;
            backdrop = new Window { Title = "OpenToken foreground verification" };
            backdrop.Content = new Grid();
            var backdropHandle = WinRT.Interop.WindowNative.GetWindowHandle(backdrop);
            var backdropPresenter = OverlappedPresenter.Create();
            backdropPresenter.IsAlwaysOnTop = true;
            backdrop.AppWindow.SetPresenter(backdropPresenter);
            backdrop.AppWindow.MoveAndResize(new RectInt32(areaUnderPopup.X + areaUnderPopup.Width - 680, areaUnderPopup.Y + 60, 660, 550));
            backdrop.Activate();
            SetForegroundWindow(backdropHandle);
            await Task.Delay(180);
            var backdropHadFocus = GetForegroundWindow() == backdropHandle;
            tray.ExerciseSelection();
            await Task.Delay(350);
            Require(visible && AppWindow.IsVisible && IsWindowVisible(hwnd), "The tray selection did not open the popup.");
            Require(WindowPrecedes(hwnd, backdropHandle), "The tray popup did not rise above the competing topmost window.");
            var focusedOnOpen = GetForegroundWindow() == hwnd;
            Require(!backdropHadFocus || focusedOnOpen, "The tray popup did not take focus from the competing window.");
            if (focusedOnOpen)
            {
                backdrop.Activate();
                SetForegroundWindow(backdropHandle);
                await Task.Delay(300);
                Require(!visible && !IsWindowVisible(hwnd), "Moving focus to the other window did not dismiss the popup.");
                tray.ExerciseSelection();
                await Task.Delay(250);
                Require(visible && WindowPrecedes(hwnd, backdropHandle), "The popup did not rise after reopening.");
            }
            var popupPosition = AppWindow.Position;
            Require(!DismissAtOutsidePoint(new PointInt32(popupPosition.X + 10, popupPosition.Y + 10)), "An inside click dismissed the popup.");
            Require(DismissAtOutsidePoint(new PointInt32(popupPosition.X - 5, popupPosition.Y + 10)) && !IsWindowVisible(hwnd),
                "The outside-click fallback did not dismiss the popup.");
            await Task.Delay(180);
            tray.ExerciseSelection();
            await Task.Delay(250);
            Require(visible && WindowPrecedes(hwnd, backdropHandle), "The popup did not rise after a fallback dismissal.");
            backdrop.Close();
            backdrop = null;
            var size = AppWindow.Size;
            var position = AppWindow.Position;
            var work = GetDisplayArea().WorkArea;
            Require(position.X >= work.X && position.Y >= work.Y && position.X + size.Width <= work.X + work.Width
                && position.Y + size.Height <= work.Y + work.Height, "The popup extends outside the taskbar monitor's work area.");

            Require(TrendTokens.Text == Short(live.Totals.Tokens), "The native metric label does not match the collector.");
            Require(live.Daily.Length == 1 && live.Activity.Hours.Sum(h => h.Tokens) == live.Totals.LocalTokens
                && live.Activity.Hours.Sum(h => h.Completed) == live.Completed
                && (live.TokenUsage.Scope == "account" ? DescendantText(Home).Contains(live.TokenUsage.Label) : tokenGraph?.Children.Count > 5),
                "Tray must open on Today with the token source visible and local hours matching local activity.");
            Require(BrandMark.Source is BitmapImage { PixelWidth: > 0 }, "The new OpenToken logo did not load.");
            await RenderPreview(Path.ChangeExtension(reportPath, ".png"));

            var snapshot = JsonSerializer.Deserialize<Dashboard>(await File.ReadAllTextAsync(Path.Combine(fixtureRoot, "snapshot.json")), new JsonSerializerOptions(JsonSerializerDefaults.Web))
                ?? throw new InvalidOperationException("The test fixture could not be read.");
            selectedDays = 7;
            data = snapshot;
            StatusLabel.Text = "Sample data";
            Render(snapshot);
            await Task.Delay(160);
            Require(tokenGraph?.Children.Count > 5 && keyFigures?.Children.Count == 3 && Home.Children.Count == 5,
                "The compact chart, work summary and dashboard action must render.");
            var reported = snapshot.Account!.Daily.Where(d => snapshot.Dates.Contains(d.Date)).Sum(d => d.Tokens);
            Require(reported == snapshot.Totals.Tokens && reported != snapshot.Totals.LocalTokens
                && snapshot.TokenUsage.RemoteDays == 7 && DescendantText(Home).Contains(Compact(reported))
                && DescendantText(Home).Contains("Codex · All devices") && TrendTokens.Text == Compact(reported),
                "Tray and trend must show the signed-in account total without adding local tokens.");
            await RenderPreview(Path.Combine(Path.GetDirectoryName(reportPath)!, "opentoken-overview-tray.png"));
            var today = snapshot.Daily[^1];
            data = snapshot with { Daily = [today], Dates = [today.Date!], Totals = snapshot.Totals with { Tokens = today.Tokens },
                TokenUsage = snapshot.TokenUsage with { RemoteDays = 1 } };
            RenderHome(data);
            Require(tokenGraph is null && DescendantText(Home).Contains(Short(today.Tokens)),
                "A remote day must not show a local hourly trace.");
            data = snapshot with { Daily = snapshot.Daily.Select((day, i) => i % 2 == 0
                ? day with { Tokens = null, TokenSource = "unavailable" } : day).ToArray() };
            RenderHome(data);
            await Task.Delay(150);
            Require(tokenReadout?.Text.EndsWith("—") == true
                && tokenGraph?.Children.OfType<Microsoft.UI.Xaml.Shapes.Polyline>().Any() == false,
                "Missing dates should break the line and display a dash.");
            var at = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
            var shortLimit = new Allowance(300, at + 45 * 60000, 92, at);
            data = snapshot with { Account = snapshot.Account! with { Windows = [shortLimit, snapshot.Account!.Windows[0]] } };
            Render(data);
            await Task.Delay(180);
            var labels = DescendantText(Home).ToHashSet();
            Require(labels.Contains("8%") && labels.Any(t => t.Contains("62% left")), "Both Codex limits must appear, with the tightest first.");
            await RenderPreview(Path.Combine(Path.GetDirectoryName(reportPath)!, "opentoken-dual-limit.png"));
            data = snapshot with { Account = snapshot.Account with { Windows = [shortLimit with { End = at - 1 }] } };
            Render(data);
            await Task.Delay(100);
            var expired = DescendantText(Home).ToHashSet();
            Require(expired.Contains("No reading") && !expired.Contains("8%"), "Expired capacity was still shown.");
            data = snapshot with { Completed = 0, TaskSizes = new TaskSizes(0, null, null, null, []),
                Activity = snapshot.Activity with { MedianMs = null, TurnsPerHour = null, FileEdits = 12, Commands = 7 } };
            Render(data);
            await Task.Delay(120);
            var ongoing = DescendantText(Home).ToHashSet();
            Require(ongoing.Contains("Commands") && ongoing.Contains("File edits") && !ongoing.Contains("Median turn"),
                "Today must show activity before the first completed turn.");
            data = snapshot with { GithubPending = true };
            Navigate("github");
            await Task.Delay(100);
            Require(DescendantText(FocusView).Contains("Syncing…") && !DescendantText(FocusView).Contains("Flagged"),
                "Zero checks rendered while waiting for GitHub.");
            data = snapshot;
            Render(snapshot);
            OpenDeliveryHistory();
            await Task.Delay(200);
            Require(Scroller.VerticalOffset > 0 && DeliveryHeading.TransformToVisual(Scroller)
                .TransformPoint(new Windows.Foundation.Point(0, 0)).Y < Scroller.ActualHeight,
                "The compact delivery shortcut did not reach GitHub history.");
            OpenUsage();
            await Task.Delay(180);
            Require(insight == "usage" && UsageCard.Visibility == Visibility.Visible && UsagePlot.Children.Count > 0,
                "The summary shortcut did not open Usage on the first visit.");
            Navigate("trends");
            await Task.Delay(180);
            Require(Choice(TrendMetric) == "work" && TrendLegend.Children.Count == 2
                && PeriodRows.Children.Count == 3 && NextReview.Visibility == Visibility.Visible,
                "The compact productivity charts or review action were missing.");
            await VerifyUsageAsync(snapshot, Path.Combine(Path.GetDirectoryName(reportPath)!, "opentoken-usage-tray.png"));
            Navigate("trends");
            ReviewNext(NextReview, new RoutedEventArgs());
            Require(selectedTask?.Id == snapshot.Insights.ReviewId && section == "tasks", "Review action opened the wrong task.");
            CloseReview();
            Navigate("engineers");
            await Task.Delay(250);
            Require(section == "engineers" && ProjectRows.Children.Count >= 2 && EditorCostRows.Children.Count >= 2
                && MergeCostRows.Children.Count >= 2 && MergeDetailRows.Children.Count > 0 && EngineerRows.Children.Count >= 2,
                "The Engineers analytics did not render their charts and details.");
            Require(snapshot.MergeCosts.Priced > 0 && snapshot.MergeCosts.Priced < snapshot.MergeCosts.Merged && Scroller.ScrollableHeight > 0
                && ProjectShareChart.Children.Count > 0 && EditorCostChart.Children.Count > 0
                && MergeCostChart.Children.Count > 0 && EngineerOutputChart.Children.Count > 0,
                "The fixture should demonstrate incomplete merge-cost coverage and a scrollable view.");
            Require(TrendCard.Visibility == Visibility.Visible && Scroller.VerticalOffset < 1 && Choice(TrendMetric) == "compare-costs"
                && TrendLegend.Visibility == Visibility.Visible && TrendLegend.Children.Count == 2
                && TrendPlot.Children.Count > 0 && TrendCostPerTask.Text == ChartCost(snapshot.DailySummary.CostPerTask)
                && TrendCostPerMerge.Text == ChartCost(snapshot.DailySummary.CostPerMerge), "The Engineers view did not lead with daily cost and aggregate values.");
            await RenderPreview(Path.Combine(Path.GetDirectoryName(reportPath)!, "opentoken-engineers.png"));

            using var isolatedCollector = new Collector(fixtureRoot);
            validationCollector = isolatedCollector;
            var firstProject = snapshot.Projects.First(project => project.Repository.Length > 0);
            var filteredProject = ProjectBox.Items.OfType<ComboBoxItem>().Single(option => (string)option.Tag == $"repo:{firstProject.Repository}");
            TrendMetric.SelectedItem = TokensPerTaskMetric;
            ProjectBox.SelectedItem = filteredProject;
            for (var i = 0; i < 30 && !RefreshButton.IsEnabled; i++) await Task.Delay(100);
            Require(data is { } filtered && filtered.Totals.Tokens == firstProject.Tokens && data.Projects.Length == 1
                && TrendTokens.Text == Short(filtered.Totals.Tokens) && TrendTokensPerTask.Text == Compact(filtered.DailySummary.TokensPerTask!.Value),
                "The native project filter did not update the daily graph and the aggregate values together.");
            validationCollector = null;
            changingFilters = true;
            ProjectBox.SelectedIndex = 0;
            changingFilters = false;
            data = snapshot;
            Render(snapshot);
            TrendMetric.SelectedItem = CostPerMergeMetric;
            Require(TrendPlot.Children.Count > 0 && TrendCostPerMerge.Text == ChartCost(snapshot.DailySummary.CostPerMerge),
                "The merged cost metric did not render.");

            var costsOffset = MergeCostsCard.TransformToVisual(Scroller).TransformPoint(new Windows.Foundation.Point(0, 0)).Y;
            Scroller.ChangeView(null, Math.Min(Scroller.ScrollableHeight, costsOffset), null, true);
            await Task.Delay(250);
            Require(Scroller.VerticalOffset > 0, "The Engineers view did not scroll to the merge cost report.");
            await RenderPreview(Path.Combine(Path.GetDirectoryName(reportPath)!, "opentoken-merge-costs.png"));

            var review = snapshot.Tasks.First(item => item.Category == "useful" && item.Link is not null);
            Navigate("tasks");
            SelectTaskOrder("completed");
            Require(TaskRows.Children.Count == snapshot.Completed, "Completed filter must match the overview.");
            TaskOrder.SelectedIndex = 1;
            await Task.Delay(100);
            Require(DescendantText(TaskRows).First() == snapshot.Tasks.MaxBy(t => t.Tokens)?.Title, "Token sorting did not show the largest task first.");
            TaskOrder.SelectedIndex = 5;
            Require(TaskRows.Children.Count == snapshot.Insights.Pending, "Unreviewed task list count does not match review coverage.");
            TaskOrder.SelectedIndex = 0;
            OpenReview(review);
            Require(TaskTitle.Text == review.Title && PullRequestBox.Items.Count > 1, "The review form did not open with the selected task and pull requests.");
            AssessmentBox.SelectedIndex = 2;
            await StoreReview(isolatedCollector, review);
            CloseReview();
            var reviewed = await isolatedCollector.Request<Dashboard>("snapshot", new { days = 7 });
            Require(reviewed.Tasks.Single(item => item.Id == review.Id).Category == "waste", "The native review failed to save in the isolated test store.");

            // A focus change during the asynchronous review can dismiss the
            // flyout. Start the explicit hide test from a verified open state.
            if (!visible) ShowPanel();
            Require(visible && IsWindowVisible(hwnd) && tray.IsRegistered, "Tray was not visible before the hide action.");
            tray.ExerciseSelection();
            await Task.Delay(200);
            Require(!IsWindowVisible(hwnd) && tray.IsRegistered, "The popup did not hide while leaving the tray icon registered.");
            tray.ExerciseSelection(keyboard: true);
            await Task.Delay(300);
            Require(IsWindowVisible(hwnd) && data == snapshot, "The tray selection failed to reopen with its state intact.");

            var insightFixture = JsonSerializer.Deserialize<Dashboard>(await File.ReadAllTextAsync(Path.Combine(fixtureRoot, "insights.json")),
                new JsonSerializerOptions(JsonSerializerDefaults.Web)) ?? throw new InvalidOperationException("Missing insights fixture.");
            await VerifyDashboardAsync(reportPath, snapshot, insightFixture, tray, fixtureRoot);

            await File.WriteAllTextAsync(reportPath, JsonSerializer.Serialize(new
            {
                passed = true, registeredInWindowsShell = true, iconBoundsReported = initialBounds.HasValue,
                clickMessageOpensHidesAndReopens = true, area = new { x = position.X, y = position.Y, width = size.Width, height = size.Height },
                aboveCompetingTopmostWindow = true, foregroundFocus = focusedOnOpen, focusDismissal = focusedOnOpen, outsideClickFallback = true,
                compactSummary = true, desktopSummary = true, accountAndGithubPages = true, dualLimits = true, expiredLimitHidden = true,
                updateReleaseFiltering = true, updateNotificationDeduplication = true, updateBanners = true,
                accountTotalsVerified = true, missingDayGapsVerified = true,
                todayHoursVerified = true, taskFilters = true, nativeProjectFilterVerified = true, productivityVerified = true, engineerFilterVerified = true,
                accountLive = live.Account?.Live, lifetimeAvailable = live.Account?.Lifetime is not null, openQueue = live.Github.Current,
                reviewPassed = true, brandLoaded = true, analyticsRendered = true, liveCollectorResponded = true,
                desktopWindowVerified = true, desktopResponsiveLayoutVerified = true, desktopAndTrayCoexist = true,
                resetAndEfficiencyChartsVerified = true, usageChartsVerified = true, observedResetMeters = live.Resets?.Length ?? 0,
                githubLinked = !string.IsNullOrEmpty(live.Settings.GithubLogin), githubIncomplete = live.GithubPartial,
                liveMerges = live.Merged, livePushes = live.PushCount, localLoginMatches = live.Settings.GithubLogin == live.Settings.LocalEngineer,
                liveTokenCount = live.Totals.Tokens, liveEditorCompletions = live.Completed, liveProjects = live.Projects.Length,
            }));
        }
        catch (Exception error)
        {
            await File.WriteAllTextAsync(reportPath, JsonSerializer.Serialize(new { passed = false, error = error.ToString() }));
            Environment.ExitCode = 1;
        }
        finally { backdrop?.Close(); app.Close(); }
    }

    private static IEnumerable<string> DescendantText(DependencyObject node)
    {
        if (node is TextBlock label) yield return label.Text;
        for (var i = 0; i < Microsoft.UI.Xaml.Media.VisualTreeHelper.GetChildrenCount(node); i++)
            foreach (var value in DescendantText(Microsoft.UI.Xaml.Media.VisualTreeHelper.GetChild(node, i))) yield return value;
    }

    private async Task VerifyDashboardAsync(string reportPath, Dashboard snapshot, Dashboard insightFixture, NotificationIcon icon, string fixtureRoot)
    {
        var dashboard = app.OpenDashboard(verifying: true) ?? throw new InvalidOperationException("The dashboard did not open.");
        Require(dashboard.AppWindow.Presenter is OverlappedPresenter
            { HasTitleBar: true, IsResizable: true, IsMinimizable: true, IsMaximizable: true, IsAlwaysOnTop: false }
            && dashboard.AppWindow.IsShownInSwitchers && IsWindowVisible(dashboard.hwnd)
            && !IsWindowVisible(hwnd) && icon.IsRegistered && dashboard.collector == collector,
            "The dashboard did not open as a regular desktop window with the existing tray and collector.");

        await dashboard.RefreshAsync();
        await Task.Delay(200);
        Require(dashboard.data is not null && dashboard.tokenGraph?.Children.Count > 5
            && dashboard.TrendTokens.Text == Short(dashboard.data.Totals.Tokens)
            && dashboard.tokenGraph.Height > (tokenGraph?.Height ?? 64) && dashboard.tokenGraph.ActualWidth > 220,
            "The desktop window did not render its larger live chart.");
        var output = Path.GetDirectoryName(reportPath)!;
        if (dashboard.data?.Settings.GithubLogin is { Length: > 0 } login)
        {
            Require(dashboard.IdentityLabel.Text == $"@{login}" && dashboard.data.Settings.LocalEngineer == login,
                "The linked GitHub account did not replace the local display name.");
            dashboard.Navigate("sources");
            Require(dashboard.AccountName.Text == $"@{login}" && dashboard.DisconnectButton.Visibility == Visibility.Visible
                && dashboard.EngineerField.Visibility == Visibility.Collapsed, "Sources did not show the linked account.");
            dashboard.Navigate("overview");
            await Task.Delay(180);
        }
        await dashboard.RenderPreview(Path.Combine(output, "opentoken-dashboard.png"));
        dashboard.Navigate("codex");
        await Task.Delay(200);
        Require(dashboard.FocusView.Children.Count >= 3, "Codex usage and work reports did not render.");
        await dashboard.RenderPreview(Path.Combine(output, "opentoken-codex.png"));
        dashboard.Navigate("github");
        await Task.Delay(200);
        Require(dashboard.FocusView.Children.Count > 0, "Missing GitHub activity.");
        await dashboard.RenderPreview(Path.Combine(output, "opentoken-github.png"));
        dashboard.Navigate("tasks");
        await Task.Delay(180);
        await dashboard.RenderPreview(Path.Combine(output, "opentoken-tasks.png"));
        dashboard.Navigate("insights");
        await Task.Delay(250);
        if (dashboard.data?.Resets is { Length: > 0 })
            await dashboard.RenderPreview(Path.Combine(output, "opentoken-resets.png"));

        dashboard.data = snapshot;
        dashboard.StatusLabel.Text = "Sample data";
        dashboard.Render(snapshot);
        dashboard.Navigate("overview");
        await Task.Delay(250);
        Require(dashboard.keyFigures?.Children.Count == 4 && dashboard.projectList?.Children.Count == 2
            && dashboard.tokenGraph?.Children.Count > 5 && dashboard.tokenReadout?.Text.Contains(Short(snapshot.Daily[^1].Tokens)) == true,
            "Summary, daily usage and project ranking must be visible.");
        await dashboard.RenderPreview(Path.Combine(output, "opentoken-productivity.png"));
        dashboard.showCompletions = true;
        dashboard.RenderHome(snapshot);
        await Task.Delay(160);
            Require(dashboard.tokenReadout?.Text.EndsWith($"{snapshot.Daily[^1].Completed} done") == true
                && !DescendantText(dashboard.Home).Contains("Tokens used")
                && DescendantText(dashboard.Home).Any(t => t.Contains("with completions")),
            "The task chart did not switch to daily completions.");
            await dashboard.RenderPreview(Path.Combine(output, "opentoken-completions.png"));
        dashboard.showCompletions = false;
            dashboard.Navigate("github");
            await Task.Delay(120);
            var details = DescendantText(dashboard.FocusView).ToHashSet();
            Require(details.Contains("Checks reported") && details.Contains("PR commits") && details.Contains("Median merge"),
                "GitHub page should report both check coverage and merges.");
            await dashboard.RenderPreview(Path.Combine(output, "opentoken-github-sample.png"));
        dashboard.Navigate("trends");
        await Task.Delay(150);
        Require(dashboard.TrendLegend.Children.Count == 2 && dashboard.PeriodRows.Children.Count == 3, "Trend comparisons were missing.");
        var bars = dashboard.TrendPlot.Children.Count;
        dashboard.trendDay = 2;
        dashboard.UpdateDayDetail();
        Require(dashboard.TrendDetail.Text.Contains(ShortDate(snapshot.Daily[2].Date!)) && dashboard.TrendPlot.Children.Count == bars
            && dashboard.dayHighlight?.Visibility == Visibility.Visible, "Inspecting a day failed.");
        dashboard.validationCollector = new Collector(fixtureRoot);
        dashboard.Navigate("overview");
        dashboard.SelectPeriod(1);
        for (var i = 0; i < 80 && !dashboard.RefreshButton.IsEnabled; i++) await Task.Delay(100);
        Require(dashboard.data?.Daily.Length == 1 && dashboard.data.Completed == snapshot.Daily[^1].Completed,
            "Today did not match the last day in the seven-day view.");
        dashboard.SelectPeriod(7);
        for (var i = 0; i < 80 && !dashboard.RefreshButton.IsEnabled; i++) await Task.Delay(100);
        Require(dashboard.data?.Daily.Length == 7, "Could not return to seven days.");
        dashboard.ToggleFilters(dashboard.FilterButton, new RoutedEventArgs());
        Require(dashboard.Filters.Visibility == Visibility.Visible, "The filter toolbar did not open.");
        var person = snapshot.Engineers.First(row => row.Completed > 0);
        dashboard.PersonBox.SelectedItem = dashboard.PersonBox.Items.OfType<ComboBoxItem>().Single(item => (string)item.Tag == person.Label);
        for (var i = 0; i < 60 && !dashboard.RefreshButton.IsEnabled; i++) await Task.Delay(100);
        Require(dashboard.data?.Engineers.Length == 1 && dashboard.data.Engineers[0].Label == person.Label
            && dashboard.data.Completed == person.Completed && dashboard.data.Totals.Tokens == person.Tokens,
            "Global engineer selection did not scope task counts and token usage.");
        dashboard.validationCollector.Dispose();
        dashboard.validationCollector = null;
        dashboard.changingFilters = true;
        dashboard.PersonBox.SelectedIndex = 0;
        dashboard.changingFilters = false;
        dashboard.data = snapshot;
        dashboard.Render(snapshot);
        dashboard.Navigate("engineers");
        var presenter = (OverlappedPresenter)dashboard.AppWindow.Presenter;
        var originalSize = dashboard.AppWindow.Size;
        var firstLayoutWasWide = dashboard.wideDashboard;
        presenter.Maximize();
        await Task.Delay(200);
        Require(presenter.State == OverlappedPresenterState.Maximized, "The dashboard did not maximize.");
        presenter.Restore();
        dashboard.AppWindow.Resize(new SizeInt32(presenter.PreferredMinimumWidth ?? 480, originalSize.Height));
        await Task.Delay(250);
        Require(!dashboard.wideDashboard && dashboard.EngineeringCards.ColumnDefinitions.Count == 1
            && Grid.GetRow(dashboard.ProjectBox) == 0 && Grid.GetRow(dashboard.PersonBox) == 1 && dashboard.OverviewCharts.ColumnDefinitions.Count == 1,
            "The reports and chart filters did not stack at narrow desktop widths.");
            dashboard.Navigate("overview");
            await Task.Delay(150);
            Require(dashboard.keyFigures?.ColumnDefinitions.Count == 2 && dashboard.tokenGraph?.ActualWidth > 220
                && dashboard.PageTitle.ActualWidth + dashboard.Dates.ActualWidth < dashboard.Toolbar.ActualWidth,
                "The overview and toolbar must fit the narrow desktop.");
            await dashboard.RenderPreview(Path.Combine(output, "opentoken-narrow.png"));
            dashboard.Navigate("engineers");
        dashboard.AppWindow.Resize(originalSize);
        await Task.Delay(250);
        Require(dashboard.wideDashboard == firstLayoutWasWide
            && dashboard.EngineeringCards.ColumnDefinitions.Count == (firstLayoutWasWide ? 2 : 1)
            && dashboard.TrendSummary.ColumnDefinitions.Count == (firstLayoutWasWide ? 4 : 2)
            && dashboard.TrendPlot.Children.Count > 0, "The desktop analytics did not adapt when widened again.");
        await dashboard.RenderPreview(Path.Combine(output, "opentoken-dashboard-engineers.png"));

        dashboard.Navigate("insights");
        dashboard.data = insightFixture;
        dashboard.Render(insightFixture);
        await Task.Delay(220);
        Require(dashboard.InsightCards.Children.Count == 3 && dashboard.ResetWindowBox.Items.Count == 2
            && dashboard.ProjectBox.Items.Count > 1 && dashboard.TrendCard.Visibility == Visibility.Collapsed,
            "The reset windows and their charts did not load in the desktop Insights view.");
        var earlier = insightFixture.Resets![0].Windows[0];
        dashboard.ChooseResetBar(WindowId(earlier));
        Require(Choice(dashboard.ResetWindowBox) == WindowId(earlier),
            "Selecting a reset bar did not change the selected period.");
        await dashboard.RenderPreview(Path.Combine(output, "opentoken-reset-layout.png"));
        dashboard.InsightTabs.SelectedItem = dashboard.EfficiencyTab;
        await Task.Delay(220);
        Require(dashboard.InsightCards.Children.Count == 3 && dashboard.PersonBox.Items.Count >= 5
            && dashboard.PersonBox.Items.OfType<ComboBoxItem>().Any(item => (string)item.Tag == "Mira"),
            "The comparison charts and global engineer choices did not render.");
        await Task.Delay(160);
        await dashboard.RenderPreview(Path.Combine(output, "opentoken-efficiency-layout.png"));
        dashboard.data = snapshot;
        dashboard.Render(snapshot);
        await dashboard.VerifyUsageAsync(snapshot, Path.Combine(output, "opentoken-usage.png"));
        VerifyUpdateNotifications(dashboard, fixtureRoot);
        await Task.Delay(150);
        Require(dashboard.UpdateBanner.ActualHeight > 0 && dashboard.UpdateLabel.ActualWidth > 0, "The release link has no layout.");
        await dashboard.RenderPreview(Path.Combine(output, "opentoken-update.png"));

        presenter.Minimize();
        Require(presenter.State == OverlappedPresenterState.Minimized, "The dashboard did not minimize.");
        Require(ReferenceEquals(dashboard, app.OpenDashboard(verifying: true)) && presenter.State != OverlappedPresenterState.Minimized,
            "Reopening did not restore the existing dashboard.");
        icon.ExerciseSelection();
        await Task.Delay(200);
        Require(IsWindowVisible(hwnd) && IsWindowVisible(dashboard.hwnd) && WindowPrecedes(hwnd, dashboard.hwnd),
            "Opening the tray popup did not keep the desktop dashboard underneath it.");
        icon.ExerciseSelection();
        await Task.Delay(200);
        Require(!IsWindowVisible(hwnd) && IsWindowVisible(dashboard.hwnd), "Hiding the popup also hid the dashboard.");

        dashboard.Close();
        await Task.Delay(200);
        Require(icon.IsRegistered && !IsWindowVisible(dashboard.hwnd),
            "Closing the dashboard did not leave the tray process running.");
        icon.ExerciseSelection();
        await Task.Delay(200);
        Require(IsWindowVisible(hwnd) && ReferenceEquals(data, snapshot), "The popup lost its view after closing the dashboard.");
        var reopened = app.OpenDashboard(verifying: true);
        Require(reopened is not null && !ReferenceEquals(dashboard, reopened) && IsWindowVisible(reopened.hwnd) && !IsWindowVisible(hwnd),
            "The dashboard did not reopen through the running app.");
        Require(reopened!.UpdateBanner.Visibility == Visibility.Visible, "The reopened dashboard lost its release banner.");
        app.PresentUpdate(null);
        Require(UpdateBanner.Visibility == Visibility.Collapsed && reopened.UpdateBanner.Visibility == Visibility.Collapsed,
            "A withdrawn release must no longer be offered.");
    }

    private void VerifyUpdateNotifications(MainWindow dashboard, string fixtureRoot)
    {
        var installed = new Version(0, 9, 0, 0);
        var next = new Version(0, 10, 0);
        static string Release(string tag = "v0.10.0", bool draft = false, bool prerelease = false, string state = "uploaded",
            string name = "OpenToken-Setup-0.10.0-x64.exe", long size = 1024) =>
            JsonSerializer.Serialize(new { tag_name = tag, draft, prerelease, html_url = "https://example.invalid/",
                assets = new[] { new { name, state, size } } });
        Require(ReleaseUpdates.FindUpdate(Release(), installed) == next, "The newer installer was missed.");
        Require(ReleaseUpdates.FindUpdate(Release(), next) is null
            && ReleaseUpdates.FindUpdate(Release(), new Version(1, 0, 0)) is null, "An equal or older version was offered.");
        foreach (var json in new[] { "{}", Release("v0.10.0-rc.1"), Release("v0.010.0"), Release("v0.10.0.0"),
            Release(draft: true), Release(prerelease: true), Release(state: "new"), Release(name: "other.exe"), Release(size: 0) })
            Require(ReleaseUpdates.FindUpdate(json, installed) is null, "An invalid or incomplete release was offered.");

        var directory = Path.Combine(fixtureRoot, "update-check");
        var submissions = 0;
        bool Accepted(Version version) { submissions++; return true; }
        var checker = new ReleaseUpdates(directory);
        checker.NotifyOnce(next, _ => false);
        checker.NotifyOnce(next, Accepted);
        checker.NotifyOnce(next, Accepted);
        var restarted = new ReleaseUpdates(directory);
        restarted.NotifyOnce(next, Accepted);
        Require(submissions == 1, "Notification retry or deduplication failed.");
        restarted.NotifyOnce(new Version(0, 10, 1), Accepted);
        Require(submissions == 2, "The next release was suppressed.");

        app.PresentUpdate(next);
        var page = new Uri("https://github.com/Shudufhadzo/OpenToken/releases/tag/v0.10.0");
        foreach (var window in new[] { this, dashboard })
            Require(window.UpdateBanner.Visibility == Visibility.Visible && window.UpdateLabel.Text.Contains("0.10.0")
                && window.UpdateBanner.Tag is Uri link && link == page, "Missing or unsafe release banner.");
    }

    private async Task VerifyUsageAsync(Dashboard snapshot, string path)
    {
        Navigate("insights");
        // On first display WinUI applies the selector's default tab during layout.
        // Select Usage only once the nested tab has appeared, like a user click.
        for (var i = 0; i < 40 && UsageTab.ActualWidth == 0; i++) await Task.Delay(25);
        Require(UsageTab.ActualWidth > 0, "The Usage tab never appeared.");
        InsightTabs.SelectedItem = UsageTab;
        for (var i = 0; i < 40 && UsagePlot.Children.Count == 0; i++) await Task.Delay(25);
        Require(insight == "usage" && UsageCard.Visibility == Visibility.Visible && ResetFilters.Visibility == Visibility.Collapsed
            && UsageLegend.Children.Count == 3 && UsageSummary.Text == Short(snapshot.Totals.Tokens)
            && UsageMix.Text.Contains(Compact(snapshot.Totals.LocalTokens)), $"Daily token mix unavailable in {section}/{insight}.");
        foreach (var (brush, expected) in new[] {
            (Mint, snapshot.Daily.Count(day => day.Input > day.Cached)),
            (Lilac, snapshot.Daily.Count(day => day.Cached > 0)),
            (OutputAccent, snapshot.Daily.Count(day => day.Output > 0))
        })
        {
            var segments = UsagePlot.Children.OfType<Border>().Count(bar => bar.Background == brush && bar.Height > 0);
            Require(expected > 0 && segments == expected, $"Daily token mix at width {UsagePlot.ActualWidth} rendered {segments}/{expected} segments.");
        }
        Require(InsightCards.Children.Single() is Grid reports && reports.ColumnDefinitions.Count == (wideDashboard ? 2 : 1)
            && reports.Children.Count == 2 && snapshot.TaskSizes.Count > 0 && snapshot.Models.Length > 1,
            "Task sizes and model comparisons did not use the expected layout.");
        var selected = snapshot.Daily[2];
        InspectUsageDay(2);
        Require(UsageDetail.Text.Contains(ShortDate(selected.Date!)) && UsageDetail.Text.Contains($"{selected.Cached:N0} cached")
            && UsageDetail.Text.Contains($"{selected.Input - selected.Cached:N0} other input")
            && usageHighlight?.Visibility == Visibility.Visible, "Day inspection did not separate cached input.");
        await Task.Delay(160);
        await RenderPreview(path);
    }

    private async Task RenderPreview(string path)
    {
        var bitmap = new RenderTargetBitmap();
        await bitmap.RenderAsync(Layout);
        Require(bitmap.PixelWidth > 0 && bitmap.PixelHeight > 0, "Could not render the WinUI popup.");
        using var reader = DataReader.FromBuffer(await bitmap.GetPixelsAsync());
        var bytes = new byte[reader.UnconsumedBufferLength];
        reader.ReadBytes(bytes);
        var dir = await StorageFolder.GetFolderFromPathAsync(Path.GetDirectoryName(path)!);
        var file = await dir.CreateFileAsync(Path.GetFileName(path), CreationCollisionOption.ReplaceExisting);
        using var stream = await file.OpenAsync(FileAccessMode.ReadWrite);
        var encoder = await BitmapEncoder.CreateAsync(BitmapEncoder.PngEncoderId, stream);
        encoder.SetPixelData(BitmapPixelFormat.Bgra8, BitmapAlphaMode.Premultiplied, (uint)bitmap.PixelWidth, (uint)bitmap.PixelHeight, 96, 96, bytes);
        await encoder.FlushAsync();
    }

    private static void Require(bool condition, string error)
    {
        if (!condition) throw new InvalidOperationException(error);
    }

    private static bool WindowPrecedes(nint desired, nint behind)
    {
        const uint previousInStack = 3;
        for (var next = GetWindow(behind, previousInStack); next != 0; next = GetWindow(next, previousInStack))
        {
            if (next == desired) return true;
        }
        return false;
    }

    [DllImport("user32.dll")] [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool IsWindowVisible(nint window);
    [DllImport("user32.dll")] private static extern nint GetWindow(nint window, uint command);
}
