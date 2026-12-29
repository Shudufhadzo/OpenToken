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
        ConfigureNavigation();
        ArrangeOverview();
        TrendCard.Background = HeroSurface;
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
            tray = new NotificationIcon(hwnd, verifying, ToggleFromTray, OpenRelease);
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
        RenderSection();
        StartLiveRefresh();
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
        var height = Math.Min((int)(642 * scale), work.Height - 2 * margin);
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
        if (!verifying && data is not null && section is ("overview" or "codex")) RenderSection();
        if (!verifying && RefreshButton.IsEnabled
            && (data is null || (CanAutoRefresh && (dataInvalidated || DateTimeOffset.Now - data.GeneratedAt > TimeSpan.FromMinutes(1)))))
            _ = RefreshAsync();
    }

    private void ToggleFromTray()
    {
        if (visible) HidePanel();
        else ShowPanel();
    }

    internal bool NotifyUpdate(Version version) => !verifying && tray?.NotifyUpdate(version) == true;

    internal void SetUpdateBanner(Version? version)
    {
        UpdateBanner.Visibility = version is null ? Visibility.Collapsed : Visibility.Visible;
        UpdateBanner.Tag = version is null ? null : ReleaseUpdates.ReleasePage(version);
        UpdateLabel.Text = version is null ? "" : $"OpenToken {version} available";
        AutomationProperties.SetName(UpdateBanner, $"{UpdateLabel.Text}. View release on GitHub");
    }

    private void UpdateClicked(object sender, RoutedEventArgs args) => OpenRelease();

    private async void OpenRelease()
    {
        if (verifying || closing || UpdateBanner.Tag is not Uri page) return;
        try { if (await Launcher.LaunchUriAsync(page)) return; }
        catch (Exception) { /* Windows may have no browser registered. */ }
        if (!closing) StatusLabel.Text = $"Open {page} in your browser.";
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

    private async Task RefreshAsync(bool sync = false, bool reuse = false)
    {
        var generation = ++request;
        dataInvalidated = false;
        var days = selectedDays;
        Loading.IsActive = true;
        Loading.Visibility = Visibility.Visible;
        RefreshButton.IsEnabled = false;
        StatusLabel.Text = sync ? "Syncing sources…" : "Reading usage…";
        try
        {
            var target = validationCollector ?? collector;
            var project = Choice(ProjectBox);
            var source = Choice(SourceBox);
            var engineer = Choice(PersonBox);
            var preview = !verifying && section == "overview" && data is null;
            var snapshot = await target.Request<Dashboard>("snapshot", new { days, project, source, engineer, refresh = sync, reuse, preview });
            if (generation != request || closing) return;
            if (snapshot.GithubPending || snapshot.AccountPending)
            {
                data = snapshot;
                Render(snapshot);
                StatusLabel.Text = "Syncing account…";
                snapshot = await target.Request<Dashboard>("snapshot", new { days, project, source, engineer, reuse = true });
                if (generation != request || closing) return;
            }
            data = snapshot;
            Render(snapshot);
            if (!verifying) app.UpdateTrayTip(snapshot.Account);
            RailStatus.Text = $"Updated {snapshot.GeneratedAt.ToLocalTime():HH:mm}";
            StatusLabel.Text = snapshot.GithubPartial ? "GitHub partial  ·  See Sources" : wideDashboard ? "" : RailStatus.Text;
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
        Boot.Visibility = Visibility.Collapsed;
        SetFilters();
        IdentityLabel.Text = snapshot.Settings.GithubLogin is { Length: > 0 } login ? $"@{login}" : snapshot.Settings.LocalEngineer;
        RenderTrend(snapshot);
        RenderSection();
    }

    private void RenderSection()
    {
        UpdateNavigation();
        Home.Visibility = section == "overview" ? Visibility.Visible : Visibility.Collapsed;
        FocusView.Visibility = section is "codex" or "github" ? Visibility.Visible : Visibility.Collapsed;
        OverviewView.Visibility = section == "trends" ? Visibility.Visible : Visibility.Collapsed;
        TasksView.Visibility = section == "tasks" ? Visibility.Visible : Visibility.Collapsed;
        EngineersView.Visibility = section == "engineers" ? Visibility.Visible : Visibility.Collapsed;
        InsightsView.Visibility = section == "insights" ? Visibility.Visible : Visibility.Collapsed;
        SourcesView.Visibility = section == "sources" ? Visibility.Visible : Visibility.Collapsed;

        UpdateOverviewLayout();
        if (data is null) return;
        if (section == "overview") RenderHome(data);
        if (section == "codex") RenderCodex(data);
        if (section == "github") RenderGithub(data);
        if (section == "trends") RenderProductivity(data);
        if (TrendCard.Visibility == Visibility.Visible) DrawTrendPlot();
        if (section == "tasks") RenderWork(data);
        if (section == "engineers") RenderEngineers(data);
        if (section == "insights") RenderInsights(data);
        if (section == "sources") RenderSources(data);
    }

    private void TaskOrderChanged(object sender, SelectionChangedEventArgs args)
    {
        if (!ready || data is null || section != "tasks") return;
        taskLimit = 12;
        RenderWork(data);
    }

    private void RenderWork(Dashboard snapshot)
    {
        RenderWorkCharts(snapshot);
        var selected = Choice(TaskOrder) switch
        {
            "tokens" => snapshot.Tasks.OrderByDescending(t => t.Tokens),
            "duration" => snapshot.Tasks.Where(t => t.DurationMs != null).OrderByDescending(t => t.DurationMs),
            "interrupted" => snapshot.Tasks.Where(t => t.Status == "Interrupted"),
            "completed" => snapshot.Tasks.Where(t => t.Status == "Completed"),
            "errors" => snapshot.Tasks.Where(t => t.FailedActions > 0).OrderByDescending(t => t.FailedActions),
            "review" => snapshot.Tasks.Where(t => t.Status == "Completed" && t.Category == "unreviewed" && t.Tokens > 0)
                .OrderByDescending(t => t.Tokens),
            _ => snapshot.Tasks.AsEnumerable()
        };
        var list = selected.ToArray();
        TaskCount.Text = $"Tasks  ·  {Compact(list.Length)}";
        var taskRows = list.Take(taskLimit).Select(task =>
        {
            var assessment = task.Category switch { "useful" => "Useful", "waste" => "Marked waste", _ => "" };
            var detail = string.Join("  ·  ", new[] { task.At.LocalDateTime.ToString("d MMM HH:mm"), task.Status,
                task.DurationMs != null ? Duration(task.DurationMs) : "", assessment }.Where(part => part.Length > 0));
            var info = Stack(4, Type(task.Title, 14, Paper, true), Type(detail, 12, Muted));
            if (task.Actions > 0) info.Children.Add(Across(12, Type($"{Short(task.FileEdits)} edits", 12, Sky),
                Type($"{Short(task.Actions)} actions", 12, Muted),
                Type(task.FailedActions > 0 ? $"{Short(task.FailedActions)} failed" : "", 12, Coral, true)));
            var label = Split(info, Stack(3, Type(Compact(task.Tokens), 16, Mint, true),
                Type(task.PricedTokens > 0 ? ChartCost(task.Cost) + (task.PricedTokens < task.Tokens ? "*" : "") : "tokens", 12, Muted)));
            ToolTipService.SetToolTip(label, $"{task.Source} · {task.Repository} · {task.Tokens:N0} tokens · {Percent(task.PricedTokens, task.Tokens)} priced");
            if (!task.Id.StartsWith("task:", StringComparison.Ordinal)) return (FrameworkElement)label;
            var action = new Button { Content = label, HorizontalAlignment = HorizontalAlignment.Stretch, HorizontalContentAlignment = HorizontalAlignment.Stretch };
            AutomationProperties.SetName(action, $"Review {task.Title}");
            action.Click += (_, _) => OpenReview(task);
            return action;
        });
        Fill(TaskRows, taskRows, "No editor tasks in this selection.");
        MoreTasks.Visibility = taskLimit < list.Length ? Visibility.Visible : Visibility.Collapsed;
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
        Fill(DeliveryRows, deliveryRows, "No activity in this selection. Check your GitHub account in Sources.");
        MoreDelivery.Visibility = deliveryLimit < snapshot.Delivery.Length ? Visibility.Visible : Visibility.Collapsed;
    }

    private void RenderSources(Dashboard snapshot)
    {
        var linked = snapshot.Settings.GithubLogin is { Length: > 0 };
        var legacy = snapshot.Settings.Repositories.Length > 0;
        AccountName.Text = linked ? $"@{snapshot.Settings.GithubLogin}" : legacy ? "Repository tracking" : "Connect a GitHub account";
        AccountDetail.Text = linked
            ? "Local work uses this login. Merges count PRs you authored across accessible projects, whoever merged them."
            : (legacy ? "Your saved repositories are still active. " : "") +
              "Connect to track your own PRs and branch pushes across projects and use your login for local activity.";
        ConnectButton.Content = linked ? "Reconnect GitHub" : "Connect GitHub";
        DisconnectButton.Visibility = linked || legacy ? Visibility.Visible : Visibility.Collapsed;
        EngineerField.Visibility = linked ? Visibility.Collapsed : Visibility.Visible;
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
        SetOptions(PersonBox, "All engineers", (data?.EngineerOptions ?? []).Select(value => (value, value)));
        SetOptions(SourceBox, "All sources", (data?.SourceOptions ?? []).Select(value => (value, value)));
        changingFilters = false;
    }

    private void OpenReview(TaskRow task)
    {
        selectedTask = task;
        TaskTitle.Text = task.Title;
        var cost = task.PricedTokens > 0 ? $" · {Currency(task.Cost)} estimated" : "";
        ReviewDetails.Text = $"{Compact(task.Tokens)} tokens · {Compact(task.Cached)} cached{cost}";
        AssessmentBox.SelectedIndex = task.Category switch { "useful" => 1, "waste" => 2, _ => 0 };
        PullRequestBox.Items.Clear();
        PullRequestBox.Items.Add(new ComboBoxItem { Content = "No pull request", Tag = "" });
        foreach (var pr in data?.PullRequests ?? [])
        {
            if (task.Repository.Length == 0 || pr.Repository == task.Repository || pr.HeadRepository == task.Repository || pr.Id == task.Link?.Id)
                PullRequestBox.Items.Add(new ComboBoxItem { Content = $"#{pr.Number} · {pr.Title}", Tag = pr.Id });
        }
        if (task.Link is null && task.LinkedPrId is { Length: > 0 } id)
            PullRequestBox.Items.Add(new ComboBoxItem { Content = $"Keep saved link · {id}", Tag = id });
        PullRequestBox.SelectedItem = PullRequestBox.Items.OfType<ComboBoxItem>().FirstOrDefault(item => (string)item.Tag == task.LinkedPrId) ?? PullRequestBox.Items[0];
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

    private async void ChangeAccount(object sender, RoutedEventArgs args) =>
        await ApplySettings(new { github = (string)((Button)sender).Tag });

    private async void SaveSettings(object sender, RoutedEventArgs args) =>
        await ApplySettings(new
        {
            localEngineer = EngineerField.Visibility == Visibility.Visible ? EngineerField.Text : null,
            timezone = TimezoneField.Text,
        });

    private async Task ApplySettings(object input)
    {
        SaveSettingsButton.IsEnabled = ConnectButton.IsEnabled = DisconnectButton.IsEnabled = false;
        StatusLabel.Text = "Updating sources…";
        try
        {
            var settings = await collector.Request<Settings>("configure", input);
            app.InvalidateOtherWindow(this);
            changingFilters = true;
            ProjectBox.SelectedIndex = SourceBox.SelectedIndex = PersonBox.SelectedIndex = 0;
            changingFilters = false;
            CloseReview();
            if (data is not null)
            {
                data = data with { Settings = settings };
                RenderSources(data);
            }
            await RefreshAsync(true);
        }
        catch (Exception error) { StatusLabel.Text = error.Message; }
        finally { SaveSettingsButton.IsEnabled = ConnectButton.IsEnabled = DisconnectButton.IsEnabled = true; }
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

    private void Navigate(string tag)
    {
        if (!ready) return;
        section = tag;
        SelectTrendMetricForSection();
        RenderSection();
        Scroller.ChangeView(null, 0, null, true);
    }

    private void FilterChanged(object sender, SelectionChangedEventArgs args) => ApplyFilters();

    private async void ApplyFilters()
    {
        if (!ready || changingFilters) return;
        taskLimit = deliveryLimit = 12;
        projectLimit = editorCostLimit = mergeCostLimit = engineerLimit = mergeDetailLimit = ReportPageSize;
        CloseReview();
        await RefreshAsync(reuse: true);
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
        var id = Choice(box);
        var items = new List<(string Id, string Label)> { ("", label) };
        items.AddRange(values);
        if (id.Length > 0 && items.All(option => option.Id != id) && box.SelectedItem is ComboBoxItem selected)
            items.Add((id, (string)selected.Content));
        InsightChoices(box, items, id);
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
        refreshTimer?.Stop();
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
