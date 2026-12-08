using Microsoft.UI.Windowing;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Automation;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Input;
using Microsoft.Win32;
using System.Globalization;
using System.Runtime.InteropServices;
using Windows.System;
using Windows.Graphics;

namespace OpenToken;

public sealed partial class MainWindow : Window
{
    private readonly App app;
    private readonly nint hwnd;
    private readonly NotificationIcon? tray;
    private readonly Collector collector;
    private readonly bool compact;
    private readonly bool verifying;
    private Dashboard? data;
    private TaskRow? selectedTask;
    private string section = "overview";
    private bool ready, opening, visible, popupHasFocused, changingFilters, changingStartup, closing;
    private bool dataInvalidated;
    private Microsoft.UI.Dispatching.DispatcherQueueTimer? outsideClickTimer;
    private bool buttonWasDown;
    private int visibilityEpoch;
    private int request, taskLimit = 12, deliveryLimit = 12;
    private static readonly CultureInfo Dollars = CultureInfo.GetCultureInfo("en-US");
    private const string StartupKey = @"Software\Microsoft\Windows\CurrentVersion\Run";

    internal MainWindow(App app, Collector collector, bool compact, bool verifying = false)
    {
        this.app = app;
        this.collector = collector;
        this.compact = compact;
        this.verifying = verifying;
        InitializeComponent();
        ArrangeCards(TasksView, 1);
        ArrangeCards(EngineeringCards, 1);
        hwnd = WinRT.Interop.WindowNative.GetWindowHandle(this);
        AppWindow.SetIcon(Path.Combine(AppContext.BaseDirectory, "OpenToken.ico"));
        if (compact)
        {
            var presenter = OverlappedPresenter.Create();
            presenter.SetBorderAndTitleBar(false, false);
            presenter.IsAlwaysOnTop = true;
            presenter.IsResizable = false;
            presenter.IsMaximizable = false;
            presenter.IsMinimizable = false;
            AppWindow.SetPresenter(presenter);
            AppWindow.IsShownInSwitchers = false;
            tray = new NotificationIcon(hwnd, verifying, ToggleFromTray);
            Activated += PopupActivated;
            Closed += (_, _) => app.Close();
        }
        else
        {
            ConfigureDashboard();
            Closed += (_, _) => Shutdown();
        }
        ready = true;
        SetFilters();
    }

    private async void PopupActivated(object sender, WindowActivatedEventArgs args)
    {
        if (args.WindowActivationState != WindowActivationState.Deactivated)
        {
            if (visible && GetForegroundWindow() == hwnd)
            {
                popupHasFocused = true;
                outsideClickTimer?.Stop();
            }
            return;
        }
        if (!visible || opening || !popupHasFocused) return;
        var epoch = visibilityEpoch;
        // Explorer can take focus just before sending the click that toggles the popup.
        await Task.Delay(110);
        if (visible && epoch == visibilityEpoch && GetForegroundWindow() != hwnd) HidePanel();
    }

    private void ShowPanel()
    {
        if (closing || tray is null) return;
        if (visible) { BringPopupForward(); return; }
        visibilityEpoch++;
        opening = true;
        var area = GetDisplayArea();
        var work = area.WorkArea;
        AppWindow.Move(new PointInt32(work.X + Math.Max(0, work.Width - 425), work.Y));
        var scale = Math.Max(96, GetDpiForWindow(hwnd)) / 96d;
        var margin = (int)(12 * scale);
        var width = Math.Min((int)(448 * scale), work.Width - 2 * margin);
        var height = Math.Min((int)(724 * scale), work.Height - 2 * margin);
        var anchor = tray.Bounds();
        var right = anchor is { } bounds ? bounds.X + bounds.Width : work.X + work.Width;
        var x = Math.Clamp(right - width + margin, work.X + margin, work.X + work.Width - width - margin);
        var y = work.Y + work.Height - height - margin;
        AppWindow.MoveAndResize(new RectInt32(x, y, width, height));
        visible = true;
        popupHasFocused = false;
        try
        {
            AppWindow.Show();
            BringPopupForward();
        }
        finally { opening = false; }
        RefreshOnOpen();
    }

    private DisplayArea GetDisplayArea()
    {
        var anchor = tray?.Bounds();
        return anchor is { } rect
            ? DisplayArea.GetFromPoint(new PointInt32(rect.X + rect.Width / 2, rect.Y + rect.Height / 2), DisplayAreaFallback.Primary)
            : DisplayArea.Primary;
    }

    private bool CanAutoRefresh => section != "sources" && selectedTask is null;
    internal void InvalidateData() => dataInvalidated = true;

    private void RefreshOnOpen()
    {
        if (!verifying && RefreshButton.IsEnabled
            && (data is null || (CanAutoRefresh && (dataInvalidated || DateTimeOffset.Now - data.GeneratedAt > TimeSpan.FromMinutes(1)))))
            _ = RefreshAsync();
    }

    private void ToggleFromTray()
    {
        if (visible) HidePanel();
        else ShowPanel();
    }

    private void BringPopupForward()
    {
        const uint preserveBounds = 0x0001 | 0x0002;
        const uint showWindow = 0x0040;
        SetWindowPos(hwnd, new nint(-1), 0, 0, 0, 0, preserveBounds | showWindow);
        Activate();
        SetForegroundWindow(hwnd);
        popupHasFocused = GetForegroundWindow() == hwnd;
        if (!verifying && !popupHasFocused) MonitorOutsideClick();
    }

    private void MonitorOutsideClick()
    {
        if (outsideClickTimer is null)
        {
            var timer = DispatcherQueue.CreateTimer();
            timer.Interval = TimeSpan.FromMilliseconds(40);
            timer.Tick += (_, _) =>
            {
                if (!visible || GetForegroundWindow() == hwnd)
                {
                    popupHasFocused = visible;
                    timer.Stop();
                    return;
                }
                var down = MouseButtonDown();
                var pressed = down && !buttonWasDown;
                buttonWasDown = down;
                if (pressed && GetCursorPos(out var point)) DismissAtOutsidePoint(point);
            };
            outsideClickTimer = timer;
        }
        buttonWasDown = MouseButtonDown();
        outsideClickTimer.Start();
    }

    private bool DismissAtOutsidePoint(PointInt32 point)
    {
        var position = AppWindow.Position;
        var size = AppWindow.Size;
        var popup = new RectInt32(position.X, position.Y, size.Width, size.Height);
        if (!visible || Contains(popup, point) || (tray?.Bounds() is { } icon && Contains(icon, point))) return false;
        HidePanel();
        return true;
    }

    private static bool Contains(RectInt32 rect, PointInt32 point) =>
        point.X >= rect.X && point.X < rect.X + rect.Width && point.Y >= rect.Y && point.Y < rect.Y + rect.Height;

    private static bool MouseButtonDown() => ((GetAsyncKeyState(1) | GetAsyncKeyState(2)) & 0x8000) != 0;

    internal void HidePanel()
    {
        if (!visible || closing) return;
        visibilityEpoch++;
        visible = false;
        popupHasFocused = false;
        outsideClickTimer?.Stop();
        AppWindow.Hide();
    }

    private Collector? validationCollector;

    private async Task RefreshAsync(bool sync = false)
    {
        var generation = ++request;
        dataInvalidated = false;
        var days = int.Parse(Choice(DaysBox) is { Length: > 0 } value ? value : "7", CultureInfo.InvariantCulture);
        Loading.IsActive = true;
        Loading.Visibility = Visibility.Visible;
        RefreshButton.IsEnabled = false;
        StatusLabel.Text = sync ? "Syncing sources…" : "Reading usage…";
        try
        {
            var snapshot = await (validationCollector ?? collector).Request<Dashboard>(
                "snapshot", new { days, project = Choice(ProjectBox), source = Choice(SourceBox), refresh = sync });
            if (generation != request || closing) return;
            data = snapshot;
            Render(snapshot);
            StatusLabel.Text = $"Updated {snapshot.GeneratedAt.ToLocalTime():HH:mm}";
        }
        catch (Exception error)
        {
            if (generation == request && !closing) StatusLabel.Text = error.Message;
        }
        finally
        {
            if (generation == request && !closing)
            {
                Loading.IsActive = false;
                Loading.Visibility = Visibility.Collapsed;
                RefreshButton.IsEnabled = true;
            }
        }
    }

    private void Render(Dashboard snapshot)
    {
        SetFilters();
        var totals = snapshot.Totals;
        CachedMetric.Text = Compact(totals.Cached);
        CacheLabel.Text = totals.Tokens > 0 ? $"{(double)totals.Cached / totals.Tokens:P0} of recorded tokens" : "No recorded usage";
        CostLabel.Text = totals.PricedTokens > 0 ? Currency(totals.Cost) : "—";
        RateLabel.Text = snapshot.PricedPerMillion is double rate ? $"{Currency(rate)} avg. / 1M priced tokens" : "No priced usage";
        CompletedLabel.Text = snapshot.Completed.ToString("N0");
        AverageLabel.Text = snapshot.AverageCompletedTokens is double average ? $"{Compact(average)} avg. tokens / task" : "Average unavailable";
        MergedLabel.Text = $"{snapshot.Merged:N0} merged";
        PushLabel.Text = $"{snapshot.PushCount:N0} pushes";
        RenderTrend(snapshot);
        RenderTokenOutcomes(snapshot);
        RenderSection();
    }

    private void RenderSection()
    {
        OverviewView.Visibility = section == "overview" ? Visibility.Visible : Visibility.Collapsed;
        TasksView.Visibility = section == "tasks" ? Visibility.Visible : Visibility.Collapsed;
        EngineersView.Visibility = section == "engineers" ? Visibility.Visible : Visibility.Collapsed;
        InsightsView.Visibility = section == "insights" ? Visibility.Visible : Visibility.Collapsed;
        SourcesView.Visibility = section == "sources" ? Visibility.Visible : Visibility.Collapsed;
        Filters.Visibility = section == "sources" ? Visibility.Collapsed : Visibility.Visible;
        TrendCard.Visibility = section is "sources" or "insights" ? Visibility.Collapsed : Visibility.Visible;
        if (data is null) return;
        if (section == "tasks") RenderWork(data);
        if (section == "engineers") RenderEngineers(data);
        if (section == "insights") RenderInsights(data);
        if (section == "sources") RenderSources(data);
    }

    private void RenderWork(Dashboard snapshot)
    {
        RenderWorkCharts(snapshot);
        var taskRows = snapshot.Tasks.Take(taskLimit).Select(task =>
        {
            var assessment = task.Category switch { "useful" => "Useful", "waste" => "Marked waste", _ => "Unreviewed" };
            var detail = string.Join(" · ", new[] { task.Source, task.Repository, task.Status, assessment }.Where(part => part.Length > 0));
            var right = task.PricedTokens > 0 ? $"{Compact(task.Tokens)} · {Currency(task.Cost)}" : Compact(task.Tokens);
            var label = Row(task.Title, detail, right);
            if (!task.Id.StartsWith("task:", StringComparison.Ordinal)) return (FrameworkElement)label;
            var action = new Button { Content = label, HorizontalAlignment = HorizontalAlignment.Stretch, HorizontalContentAlignment = HorizontalAlignment.Stretch };
            AutomationProperties.SetName(action, $"Review {task.Title}");
            action.Click += (_, _) => OpenReview(task);
            return action;
        });
        Fill(TaskRows, taskRows, "No editor tasks in this selection.");
        MoreTasks.Visibility = taskLimit < snapshot.Tasks.Length ? Visibility.Visible : Visibility.Collapsed;
        var deliveryRows = snapshot.Delivery.Take(deliveryLimit).Select(item =>
        {
            var detail = string.Join(" · ", new[] { item.Repository, item.Engineer, item.Status ?? "Push" }.Where(part => !string.IsNullOrEmpty(part)));
            var label = Row(item.Title, detail, item.LinkedUsage is { } usage ? $"{Compact(usage.Tokens)} linked" : "");
            if (!Uri.TryCreate(item.Url, UriKind.Absolute, out var uri) || uri.Scheme != Uri.UriSchemeHttps || uri.Host != "github.com") return (FrameworkElement)label;
            var action = new Button { Content = label, HorizontalAlignment = HorizontalAlignment.Stretch, HorizontalContentAlignment = HorizontalAlignment.Stretch };
            AutomationProperties.SetName(action, $"Open {item.Title} on GitHub");
            action.Click += async (_, _) => await Launcher.LaunchUriAsync(uri);
            return action;
        });
        Fill(DeliveryRows, deliveryRows, "Add your GitHub repositories in Sources to see delivery activity.");
        MoreDelivery.Visibility = deliveryLimit < snapshot.Delivery.Length ? Visibility.Visible : Visibility.Collapsed;
    }

    private void RenderSources(Dashboard snapshot)
    {
        RepositoriesField.Text = string.Join(", ", snapshot.Settings.Repositories);
        EngineerField.Text = snapshot.Settings.LocalEngineer;
        TimezoneField.Text = snapshot.Settings.Timezone;
        Fill(SourceRows, snapshot.SourcesStatus.Select(source => Row(source.Label, source.Detail)), "No source activity yet.");
        changingStartup = true;
        using var key = Registry.CurrentUser.OpenSubKey(StartupKey);
        StartupSwitch.IsOn = key?.GetValue("OpenToken") is string;
        changingStartup = false;
    }

    private void SetFilters()
    {
        changingFilters = true;
        SetOptions(ProjectBox, "All projects", (data?.ProjectOptions ?? []).Select(project => (project.Id, project.Label)));
        SetOptions(InsightProjectBox, "All projects", (data?.ProjectOptions ?? []).Select(project => (project.Id, project.Label)));
        InsightProjectBox.SelectedIndex = ProjectBox.SelectedIndex;
        SetOptions(SourceBox, "All sources", (data?.SourceOptions ?? []).Select(value => (value, value)));
        changingFilters = false;
    }

    private void OpenReview(TaskRow task)
    {
        selectedTask = task;
        TaskTitle.Text = task.Title;
        var cost = task.PricedTokens > 0 ? $" · {Currency(task.Cost)} estimated" : "";
        ReviewDetails.Text = $"{task.Tokens:N0} tokens · {task.Cached:N0} cached input{cost}";
        AssessmentBox.SelectedIndex = task.Category switch { "useful" => 1, "waste" => 2, _ => 0 };
        PullRequestBox.Items.Clear();
        PullRequestBox.Items.Add(new ComboBoxItem { Content = "No pull request", Tag = "" });
        foreach (var pr in data?.PullRequests ?? [])
        {
            if (task.Repository.Length == 0 || pr.Repository == task.Repository || pr.HeadRepository == task.Repository || pr.Id == task.Link?.Id)
                PullRequestBox.Items.Add(new ComboBoxItem { Content = $"#{pr.Number} · {pr.Title}", Tag = pr.Id });
        }
        PullRequestBox.SelectedItem = PullRequestBox.Items.OfType<ComboBoxItem>().FirstOrDefault(item => (string)item.Tag == task.Link?.Id) ?? PullRequestBox.Items[0];
        SuggestionLabel.Text = task.Suggestion is { } suggestion ? $"Suggested pull request #{suggestion.Number}. Select it to confirm the link." : "";
        SuggestionLabel.Visibility = task.Suggestion is null ? Visibility.Collapsed : Visibility.Visible;
        ReviewCard.Visibility = Visibility.Visible;
        TaskTitle.Focus(FocusState.Programmatic);
        TaskTitle.StartBringIntoView();
    }

    private void CloseReview()
    {
        selectedTask = null;
        ReviewCard.Visibility = Visibility.Collapsed;
    }

    private async void SaveReview(object sender, RoutedEventArgs args)
    {
        if (selectedTask is not { } task) return;
        SaveReviewButton.IsEnabled = false;
        try
        {
            await StoreReview(collector, task);
            app.InvalidateOtherWindow(this);
            CloseReview();
            await RefreshAsync();
        }
        catch (Exception error) { StatusLabel.Text = error.Message; }
        finally { SaveReviewButton.IsEnabled = true; }
    }

    private Task<JsonResult> StoreReview(Collector target, TaskRow task) =>
        target.Request<JsonResult>("review", new { id = task.Id, title = TaskTitle.Text, category = Choice(AssessmentBox), prId = Choice(PullRequestBox) });

    private async void SaveSettings(object sender, RoutedEventArgs args)
    {
        SaveSettingsButton.IsEnabled = false;
        try
        {
            await collector.Request<Settings>("configure", new
            {
                repositories = RepositoriesField.Text.Split(new[] { ',', ' ', '\r', '\n', '\t' }, StringSplitOptions.RemoveEmptyEntries),
                localEngineer = EngineerField.Text, timezone = TimezoneField.Text,
            });
            app.InvalidateOtherWindow(this);
            changingFilters = true;
            ProjectBox.SelectedIndex = SourceBox.SelectedIndex = 0;
            changingFilters = false;
            await RefreshAsync(true);
        }
        catch (Exception error) { StatusLabel.Text = error.Message; }
        finally { SaveSettingsButton.IsEnabled = true; }
    }

    private void ChangeStartup(object sender, RoutedEventArgs args)
    {
        if (changingStartup || verifying) return;
        try
        {
            using var key = Registry.CurrentUser.CreateSubKey(StartupKey);
            if (StartupSwitch.IsOn) key.SetValue("OpenToken", $"\"{Environment.ProcessPath}\" --background");
            else key.DeleteValue("OpenToken", throwOnMissingValue: false);
        }
        catch (Exception error)
        {
            StatusLabel.Text = error.Message;
            changingStartup = true;
            StartupSwitch.IsOn = !StartupSwitch.IsOn;
            changingStartup = false;
        }
    }

    private void SelectSection(SelectorBar sender, SelectorBarSelectionChangedEventArgs args)
    {
        if (!ready || sender.SelectedItem?.Tag is not string tag) return;
        section = tag;
        SelectTrendMetricForSection();
        RenderSection();
        Scroller.ChangeView(null, 0, null, true);
    }

    private async void FilterChanged(object sender, SelectionChangedEventArgs args)
    {
        if (!ready || changingFilters) return;
        taskLimit = deliveryLimit = 12;
        projectLimit = editorCostLimit = mergeCostLimit = engineerLimit = mergeDetailLimit = ReportPageSize;
        CloseReview();
        await RefreshAsync();
    }

    private void ShowMoreTasks(object sender, RoutedEventArgs args) { taskLimit += 12; if (data is not null) RenderWork(data); }
    private void ShowMoreDelivery(object sender, RoutedEventArgs args) { deliveryLimit += 12; if (data is not null) RenderWork(data); }
    private void CancelReview(object sender, RoutedEventArgs args) => CloseReview();
    private async void RefreshClicked(object sender, RoutedEventArgs args) => await RefreshAsync(true);
    private void DashboardClicked(object sender, RoutedEventArgs args) => app.OpenDashboard();
    private void HideClicked(object sender, RoutedEventArgs args) => HidePanel();
    private void ExitClicked(object sender, RoutedEventArgs args) => app.Close();
    private void EscapePressed(KeyboardAccelerator sender, KeyboardAcceleratorInvokedEventArgs args)
    {
        if (compact) HidePanel();
        else if (selectedTask is not null) CloseReview();
        else return;
        args.Handled = true;
    }

    private static string Choice(ComboBox box) => (box.SelectedItem as ComboBoxItem)?.Tag as string ?? "";
    private static void SetOptions(ComboBox box, string label, IEnumerable<(string Id, string Label)> values)
    {
        var selected = box.SelectedItem as ComboBoxItem;
        var id = selected?.Tag as string ?? "";
        box.Items.Clear();
        box.Items.Add(new ComboBoxItem { Content = label, Tag = "" });
        foreach (var value in values) box.Items.Add(new ComboBoxItem { Content = value.Label, Tag = value.Id });
        var chosen = box.Items.OfType<ComboBoxItem>().FirstOrDefault(item => (string)item.Tag == id);
        if (chosen is null && selected is not null)
        {
            chosen = new ComboBoxItem { Content = selected.Content, Tag = id };
            box.Items.Add(chosen);
        }
        box.SelectedItem = chosen ?? box.Items[0];
    }

    private static string Currency(double value) => value.ToString("C2", Dollars);
    private static string Compact(double value) => value switch
    {
        >= 1e9 => $"{value / 1e9:0.##}B",
        >= 1e6 => $"{value / 1e6:0.##}M",
        >= 1e3 => $"{value / 1e3:0.##}K",
        _ => $"{value:0}",
    };

    private static string ShortDate(string value) => DateTime.TryParseExact(value, "yyyy-MM-dd", CultureInfo.InvariantCulture, DateTimeStyles.None, out var date)
        ? date.ToString("d MMM") : value;

    private TextBlock Caption(string text) => new() { Text = text, Style = (Style)Layout.Resources["Caption"] };

    private Grid Row(string title, string detail, string value = "")
    {
        var grid = new Grid { ColumnSpacing = 8, Margin = new Thickness(4, 3, 4, 3) };
        grid.ColumnDefinitions.Add(new ColumnDefinition());
        grid.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        var left = new StackPanel { Spacing = 3 };
        left.Children.Add(new TextBlock { Text = title, FontWeight = Microsoft.UI.Text.FontWeights.SemiBold, TextWrapping = TextWrapping.Wrap });
        left.Children.Add(Caption(detail));
        var right = new TextBlock { Text = value, FontSize = 12, VerticalAlignment = VerticalAlignment.Center };
        Grid.SetColumn(right, 1);
        grid.Children.Add(left);
        grid.Children.Add(right);
        return grid;
    }

    private void Fill(StackPanel panel, IEnumerable<FrameworkElement> elements, string fallback)
    {
        panel.Children.Clear();
        foreach (var item in elements) panel.Children.Add(item);
        if (panel.Children.Count == 0) panel.Children.Add(Caption(fallback));
    }

    internal void Shutdown()
    {
        if (closing) return;
        closing = true;
        outsideClickTimer?.Stop();
        tray?.Dispose();
    }

    private sealed record JsonResult(bool Saved);
    [DllImport("user32.dll")] private static extern uint GetDpiForWindow(nint window);
    [DllImport("user32.dll")] private static extern nint GetForegroundWindow();
    [DllImport("user32.dll")] private static extern short GetAsyncKeyState(int key);
    [DllImport("user32.dll")] [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool GetCursorPos(out PointInt32 point);
    [DllImport("user32.dll")] [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool SetForegroundWindow(nint window);
    [DllImport("user32.dll")] [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool SetWindowPos(nint window, nint after, int x, int y, int width, int height, uint flags);
}
