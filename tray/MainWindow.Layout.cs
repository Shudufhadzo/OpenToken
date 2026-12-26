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

        Page.Padding = new Thickness(18, 16, 14, 10);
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

        Page.Padding = wide ? new Thickness(24, 18, 20, 10) : new Thickness(16, 12, 12, 10);
        Rail.Visibility = wide ? Visibility.Visible : Visibility.Collapsed;
        MenuButton.Visibility = wide ? Visibility.Collapsed : Visibility.Visible;
        PageTitle.FontSize = wide ? 26 : 18;
        DatesLabel.Visibility = wide ? Visibility.Visible : Visibility.Collapsed;
        ArrangeOverview();
        TrendPlot.Height = wide ? 194 : 176;
        TrendCard.Padding = new Thickness(wide ? 19 : 14);
        ArrangeCards(TrendSummary, wide ? 4 : 2);
        ArrangeCards(TasksView, wide ? 2 : 1);
        ArrangeCards(EngineeringCards, wide ? 2 : 1);
        SourcesView.HorizontalAlignment = wide ? HorizontalAlignment.Left : HorizontalAlignment.Stretch;
        SourcesView.MaxWidth = wide ? 720 : double.PositiveInfinity;
        if (ready && data is not null && section != "sources") RenderSection();
    }

    private void ArrangeOverview()
    {
        ArrangeCards(Filters, wideDashboard ? 4 : 2);
        ArrangeCards(OverviewCharts, 1);
        ArrangeCards(Highlights, wideDashboard ? 2 : 1);
        ArrangeCards(Breakdowns, wideDashboard ? 2 : 1);
        UpdateOverviewLayout();
    }

    private void UpdateOverviewLayout()
    {
        OverviewCharts.Visibility = TrendCard.Visibility = section is "trends" or "engineers"
            ? Visibility.Visible : Visibility.Collapsed;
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
