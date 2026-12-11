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

            Require(TrendTokens.Text == Compact(live.Totals.Tokens), "The native metric label does not match the collector.");
            Require(BrandMark.Source is BitmapImage { PixelWidth: > 0 }, "The new OpenToken logo did not load.");
            await RenderPreview(Path.ChangeExtension(reportPath, ".png"));

            var snapshot = JsonSerializer.Deserialize<Dashboard>(await File.ReadAllTextAsync(Path.Combine(fixtureRoot, "snapshot.json")), new JsonSerializerOptions(JsonSerializerDefaults.Web))
                ?? throw new InvalidOperationException("The test fixture could not be read.");
            data = snapshot;
            StatusLabel.Text = "Sample data";
            Render(snapshot);
            await Task.Delay(160);
            Require(Choice(TrendMetric) == "work" && TrendLegend.Children.Count == 2 && Distribution.Children.Count == 2
                && OverviewMetrics.Children.Count == 4 && PeriodRows.Children.Count == 3 && NextReview.Visibility == Visibility.Visible,
                "The compact productivity charts or review action were missing.");
            await RenderPreview(Path.Combine(Path.GetDirectoryName(reportPath)!, "opentoken-overview-tray.png"));
            ReviewNext(NextReview, new RoutedEventArgs());
            Require(selectedTask?.Id == snapshot.Insights.ReviewId && section == "tasks", "Review action opened the wrong task.");
            CloseReview();
            Sections.SelectedItem = EngineersTab;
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
                && TrendTokens.Text == Compact(filtered.Totals.Tokens) && TrendTokensPerTask.Text == Compact(filtered.DailySummary.TokensPerTask!.Value),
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
            Sections.SelectedItem = TasksTab;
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
                aggregateChartFirst = true, nativeProjectFilterVerified = true, productivityVerified = true, engineerFilterVerified = true,
                reviewPassed = true, brandLoaded = true, analyticsRendered = true, liveCollectorResponded = true,
                desktopWindowVerified = true, desktopResponsiveLayoutVerified = true, desktopAndTrayCoexist = true,
                resetAndEfficiencyChartsVerified = true, observedResetMeters = live.Resets?.Length ?? 0,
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
        Require(dashboard.data is not null && dashboard.TrendPlot.Children.Count > 0
            && dashboard.TrendTokens.Text == Compact(dashboard.data.Totals.Tokens)
            && dashboard.TrendPlot.Height > TrendPlot.Height && dashboard.TrendPlot.ActualWidth > TrendPlot.ActualWidth,
            "The desktop window did not render its larger live chart.");
        var output = Path.GetDirectoryName(reportPath)!;
        if (dashboard.data?.Settings.GithubLogin is { Length: > 0 } login)
        {
            Require(dashboard.IdentityLabel.Text == $"@{login}" && dashboard.data.Settings.LocalEngineer == login,
                "The linked GitHub account did not replace the local display name.");
            dashboard.Sections.SelectedItem = dashboard.SourcesTab;
            Require(dashboard.AccountName.Text == $"@{login}" && dashboard.DisconnectButton.Visibility == Visibility.Visible
                && dashboard.EngineerField.Visibility == Visibility.Collapsed, "Sources did not show the linked account.");
            dashboard.Sections.SelectedItem = dashboard.OverviewTab;
            await Task.Delay(180);
        }
        await dashboard.RenderPreview(Path.Combine(output, "opentoken-dashboard.png"));
        dashboard.Sections.SelectedItem = dashboard.InsightsTab;
        await Task.Delay(250);
        if (dashboard.data?.Resets is { Length: > 0 })
            await dashboard.RenderPreview(Path.Combine(output, "opentoken-resets.png"));

        dashboard.data = snapshot;
        dashboard.StatusLabel.Text = "Sample data";
        dashboard.Render(snapshot);
        dashboard.Sections.SelectedItem = dashboard.OverviewTab;
        await Task.Delay(250);
        Require(dashboard.OverviewMetrics.Children.Count == 4 && dashboard.Distribution.Children.Count == 2
            && dashboard.TrendLegend.Children.Count == 2 && dashboard.PeriodRows.Children.Count == 3,
            "Productivity metrics, daily delivery and project split must all be visible.");
        await dashboard.RenderPreview(Path.Combine(output, "opentoken-productivity.png"));
        var bars = dashboard.TrendPlot.Children.Count;
        dashboard.trendDay = 2;
        dashboard.UpdateDayDetail();
        Require(dashboard.TrendDetail.Text.Contains(ShortDate(snapshot.Daily[2].Date!)) && dashboard.TrendPlot.Children.Count == bars
            && dashboard.dayHighlight?.Visibility == Visibility.Visible, "Inspecting a day failed.");
        dashboard.validationCollector = new Collector(fixtureRoot);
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
        dashboard.Sections.SelectedItem = dashboard.EngineersTab;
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
        dashboard.AppWindow.Resize(originalSize);
        await Task.Delay(250);
        Require(dashboard.wideDashboard == firstLayoutWasWide
            && dashboard.EngineeringCards.ColumnDefinitions.Count == (firstLayoutWasWide ? 2 : 1)
            && dashboard.TrendSummary.ColumnDefinitions.Count == (firstLayoutWasWide ? 4 : 2)
            && dashboard.TrendPlot.Children.Count > 0, "The desktop analytics did not adapt when widened again.");
        await dashboard.RenderPreview(Path.Combine(output, "opentoken-dashboard-engineers.png"));

        dashboard.Sections.SelectedItem = dashboard.InsightsTab;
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
