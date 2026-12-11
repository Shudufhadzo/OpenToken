using Microsoft.UI.Windowing;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Windows.Graphics;

namespace OpenToken;

public sealed partial class MainWindow
{
    private bool wideDashboard;

    private void ConfigureDashboard()
    {
        HideButton.Visibility = Visibility.Collapsed;
        OpenDashboardButton.Visibility = Visibility.Collapsed;
        AppWindow.IsShownInSwitchers = true;

        var area = DisplayArea.GetFromWindowId(AppWindow.Id, DisplayAreaFallback.Primary);
        var work = area.WorkArea;
        var scale = Math.Max(96, GetDpiForWindow(hwnd)) / 96d;
        var margin = (int)(24 * scale);
        var width = Math.Min((int)(1216 * scale), work.Width - 2 * margin);
        var height = Math.Min((int)(848 * scale), work.Height - 2 * margin);
        AppWindow.MoveAndResize(new RectInt32(work.X + (work.Width - width) / 2, work.Y + (work.Height - height) / 2, width, height));
        var presenter = (OverlappedPresenter)AppWindow.Presenter;
        presenter.PreferredMinimumWidth = Math.Min(width, (int)(480 * scale));
        presenter.PreferredMinimumHeight = Math.Min(height, (int)(440 * scale));

        Layout.Padding = new Thickness(22, 16, 22, 13);
        TrendPlot.Height = 176;
        Layout.SizeChanged += (_, args) => SetDashboardLayout(args.NewSize.Width);
    }

    internal void ShowDashboard()
    {
        if (closing) return;
        if (AppWindow.Presenter is OverlappedPresenter { State: OverlappedPresenterState.Minimized } presenter)
            presenter.Restore();
        if (!AppWindow.IsVisible) AppWindow.Show();
        Activate();
        SetForegroundWindow(hwnd);
        RefreshOnOpen();
    }

    private void SetDashboardLayout(double width)
    {
        var wide = width >= 994;
        if (wide == wideDashboard) return;
        wideDashboard = wide;

        var padding = wide ? 28 : 22;
        Layout.Padding = new Thickness(padding, 16, padding, 13);
        Toolbar.ColumnSpacing = wide ? 16 : 0;
        Grid.SetRow(Filters, wide ? 0 : 1);
        Grid.SetColumn(Filters, wide ? 1 : 0);
        Grid.SetColumnSpan(Filters, wide ? 1 : 2);
        Filters.Width = wide ? Math.Min(660, width - 494) : double.NaN;
        ArrangeOverview();
        TrendPlot.Height = wide ? 194 : 176;
        TrendCard.Padding = new Thickness(wide ? 19 : 14);
        ArrangeCards(TrendSummary, wide ? 4 : 2);
        if (data is not null && section == "overview") RenderProductivity(data);
        ArrangeCards(TasksView, wide ? 2 : 1);
        ArrangeCards(EngineeringCards, wide ? 2 : 1);
        SourcesView.HorizontalAlignment = wide ? HorizontalAlignment.Left : HorizontalAlignment.Stretch;
        SourcesView.MaxWidth = wide ? 720 : double.PositiveInfinity;
        if (section == "insights" && data is not null) RenderInsights(data);
    }

    private void ArrangeOverview()
    {
        ArrangeCards(Filters, wideDashboard ? 4 : 2);
        if (wideDashboard) Filters.ColumnDefinitions[0].Width = new GridLength(102);
        ArrangeCards(OverviewCharts, wideDashboard ? 2 : 1);
        ArrangeCards(OverviewMetrics, wideDashboard ? 4 : 2);
        ArrangeCards(Highlights, wideDashboard ? 2 : 1);
        ArrangeCards(Breakdowns, wideDashboard ? 2 : 1);
        UpdateOverviewLayout();
    }

    private void UpdateOverviewLayout()
    {
        var overview = section == "overview";
        OverviewMetrics.Visibility = DistributionCard.Visibility = overview ? Visibility.Visible : Visibility.Collapsed;
        TrendSummary.Visibility = overview ? Visibility.Collapsed : Visibility.Visible;
        OverviewCharts.Visibility = TrendCard.Visibility = section is "sources" or "insights" ? Visibility.Collapsed : Visibility.Visible;
        if (wideDashboard)
        {
            OverviewCharts.ColumnDefinitions[0].Width = new GridLength(1.85, GridUnitType.Star);
            OverviewCharts.ColumnDefinitions[1].Width = overview ? new GridLength(1, GridUnitType.Star) : new GridLength(0);
        }
        Grid.SetColumnSpan(TrendCard, wideDashboard && !overview ? 2 : 1);
    }

    private static void ArrangeCards(Grid grid, int columns)
    {
        grid.ColumnDefinitions.Clear();
        grid.RowDefinitions.Clear();
        for (var i = 0; i < columns; i++) grid.ColumnDefinitions.Add(new ColumnDefinition());
        for (var i = 0; i < grid.Children.Count; i++)
        {
            if (i % columns == 0) grid.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });
            var card = (FrameworkElement)grid.Children[i];
            Grid.SetRow(card, i / columns);
            Grid.SetColumn(card, i % columns);
        }
    }
}
