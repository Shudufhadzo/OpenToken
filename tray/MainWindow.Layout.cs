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
        var width = Math.Min((int)(1160 * scale), work.Width - 2 * margin);
        var height = Math.Min((int)(780 * scale), work.Height - 2 * margin);
        AppWindow.MoveAndResize(new RectInt32(work.X + (work.Width - width) / 2, work.Y + (work.Height - height) / 2, width, height));
        var presenter = (OverlappedPresenter)AppWindow.Presenter;
        presenter.PreferredMinimumWidth = Math.Min(width, (int)(480 * scale));
        presenter.PreferredMinimumHeight = Math.Min(height, (int)(440 * scale));

        Layout.Padding = new Thickness(22, 16, 22, 13);
        TrendPlot.Height = 218;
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
        var wide = width >= 880;
        if (wide == wideDashboard) return;
        wideDashboard = wide;

        var padding = wide ? 28 : 22;
        Layout.Padding = new Thickness(padding, 16, padding, 13);
        Toolbar.ColumnSpacing = wide ? 16 : 0;
        Grid.SetRow(Filters, wide ? 0 : 1);
        Grid.SetColumn(Filters, wide ? 1 : 0);
        Grid.SetColumnSpan(Filters, wide ? 1 : 2);
        Filters.Width = wide ? 355 : double.NaN;

        TrendControls.ColumnDefinitions[1].Width = new GridLength(wide ? 220 : 156);
        TrendControls.ColumnDefinitions[2].Width = new GridLength(wide ? 230 : 0);
        Grid.SetColumn(ProjectBox, wide ? 2 : 1);
        Grid.SetRow(TrendMetric, wide ? 0 : 1);
        Grid.SetColumn(TrendMetric, wide ? 1 : 0);
        Grid.SetColumnSpan(TrendMetric, wide ? 1 : 3);
        TrendPlot.Height = wide ? 252 : 218;
        TrendCard.Padding = new Thickness(wide ? 18 : 12);

        ArrangeCards(TrendSummary, wide ? 4 : 2);
        ArrangeCards(OverviewMetrics, wide ? 4 : 2);
        ArrangeCards(TasksView, wide ? 2 : 1);
        ArrangeCards(EngineeringCards, wide ? 2 : 1);
        SourcesView.HorizontalAlignment = wide ? HorizontalAlignment.Left : HorizontalAlignment.Stretch;
        SourcesView.MaxWidth = wide ? 720 : double.PositiveInfinity;
        if (section == "insights" && data is not null) RenderInsights(data);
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
