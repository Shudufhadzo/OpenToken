using Microsoft.UI;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Automation;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Input;
using Microsoft.UI.Xaml.Media;
using Microsoft.UI.Xaml.Shapes;
using System.Globalization;
using Windows.Foundation;
using Windows.System;
using ChartPath = Microsoft.UI.Xaml.Shapes.Path;

namespace OpenToken;

public sealed partial class MainWindow
{
    private readonly Dictionary<string, string> sectionMetrics = new()
    {
        ["overview"] = "tokens", ["tasks"] = "tokens-per-task", ["engineers"] = "compare-costs",
    };
    private DailyMetrics[] chartDays = [];
    private int trendDay = -1;
    private static readonly Brush ReviewAccent = new SolidColorBrush(ColorHelper.FromArgb(255, 194, 99, 59));
    private static readonly Brush ChartNeutral = new SolidColorBrush(ColorHelper.FromArgb(255, 132, 146, 143));
    private static readonly Brush ChartGold = new SolidColorBrush(ColorHelper.FromArgb(255, 180, 132, 53));
    private static readonly Brush QuietGrid = new SolidColorBrush(ColorHelper.FromArgb(65, 127, 137, 145));

    private void SelectTrendMetricForSection()
    {
        if (!sectionMetrics.TryGetValue(section, out var metric)) return;
        TrendMetric.SelectedItem = TrendMetric.Items.OfType<ComboBoxItem>().First(item => (string)item.Tag == metric);
        trendDay = -1;
        DrawTrendPlot();
    }

    private void ChangeTrendMetric(object sender, SelectionChangedEventArgs args)
    {
        if (!ready) return;
        if (sectionMetrics.ContainsKey(section)) sectionMetrics[section] = Choice(TrendMetric);
        trendDay = -1;
        DrawTrendPlot();
    }

    private void TrendResized(object sender, SizeChangedEventArgs args) => DrawTrendPlot();

    private void ReadTrendDay(object sender, KeyRoutedEventArgs args)
    {
        if (args.Key is not VirtualKey.Left and not VirtualKey.Right || chartDays.Length == 0) return;
        var step = args.Key == VirtualKey.Right ? 1 : -1;
        trendDay = Math.Clamp(trendDay < 0 ? chartDays.Length - 1 : trendDay + step, 0, chartDays.Length - 1);
        DrawTrendPlot();
        args.Handled = true;
    }

    private void RenderTrend(Dashboard snapshot)
    {
        chartDays = snapshot.Daily;
        trendDay = -1;
        var summary = snapshot.DailySummary;
        TrendTokens.Text = Compact(summary.Tokens);
        TrendTokensPerTask.Text = summary.TokensPerTask is double tokens ? Compact(tokens) : "—";
        TrendCostPerTask.Text = ChartCost(summary.CostPerTask);
        TrendCostPerMerge.Text = ChartCost(summary.CostPerMerge);
        ToolTipService.SetToolTip(TrendTokensPerTask, $"{summary.TasksWithUsage:N0} of {summary.Completed:N0} completed tasks with usage");
        ToolTipService.SetToolTip(TrendCostPerTask, $"{summary.PricedTasks:N0} of {summary.Completed:N0} completed tasks priced");
        ToolTipService.SetToolTip(TrendCostPerMerge, $"{summary.PricedMerges:N0} of {summary.Merges:N0} merged PRs priced");
        DrawTrendPlot();
    }

    private void DrawTrendPlot()
    {
        if (!ready || chartDays.Length == 0 || TrendPlot.ActualWidth < 100) return;
        var metric = Choice(TrendMetric);
        var compare = metric == "compare-costs";
        var money = compare || metric is "cost-per-task" or "cost-per-merge";
        Func<double, string> format = money ? value => ChartCost(value) : Compact;
        var bars = chartDays.Select(day => DayValue(day, metric)).ToArray();
        var other = compare ? chartDays.Select(day => day.CostPerMerge).ToArray() : null;
        var colors = metric == "cost-per-merge" ? DeliveryAccent : UsageAccent;
        TrendLegend.Visibility = compare ? Visibility.Visible : Visibility.Collapsed;
        if (compare && TrendLegend.Children.Count == 0)
        {
            TrendLegend.Children.Add(KeyLabel("Cost per task", UsageAccent));
            TrendLegend.Children.Add(KeyLabel("Cost per merged PR", DeliveryAccent));
        }
        DrawDaily(TrendPlot, chartDays, bars, other, format, colors, DeliveryAccent, trendDay, index =>
        {
            trendDay = index;
            DrawTrendPlot();
        }, "per task", "per merged PR");

        if (trendDay >= 0 && trendDay < chartDays.Length)
        {
            var day = chartDays[trendDay];
            var number = bars[trendDay] is double value ? format(value) : "No value";
            if (compare)
            {
                TrendDetail.Text = $"{ShortDate(day.Date!)} · {ChartCost(day.CostPerTask)} per task · {ChartCost(day.CostPerMerge)} per merged PR";
                return;
            }
            var coverage = metric switch
            {
                "cost-per-merge" => $" · {day.PricedMerges:N0}/{day.Merges:N0} merges priced",
                "cost-per-task" => $" · {day.PricedTasks:N0}/{day.Completed:N0} tasks priced",
                "tokens-per-task" => $" · {day.TasksWithUsage:N0}/{day.Completed:N0} tasks with usage",
                _ => "",
            };
            TrendDetail.Text = $"{ShortDate(day.Date!)} · {number}{coverage}";
        }
        else
        {
            TrendDetail.Text = metric switch
            {
                "cost-per-merge" => "Daily average across priced merges. Select a bar for coverage.",
                "cost-per-task" => "Daily average across fully priced tasks on their completion date.",
                "tokens-per-task" => "Daily average across completed tasks with recorded usage.",
                "compare-costs" => "Average estimated cost by day. Select a bar to inspect.",
                _ => "Total recorded tokens by day. Select a bar for its value.",
            };
        }
    }

    private static double? DayValue(DailyMetrics day, string metric) => metric switch
    {
        "tokens-per-task" => day.TokensPerTask,
        "cost-per-task" or "compare-costs" => day.CostPerTask,
        "cost-per-merge" => day.CostPerMerge,
        _ => day.Tokens,
    };

    private static string ChartCost(double? value) => value switch
    {
        null => "—",
        > 0 and < 0.01 => value.Value.ToString("$0.0000", Dollars),
        _ => Currency(value.Value),
    };

    private void DrawDaily(Canvas plot, DailyMetrics[] days, double?[] first, double?[]? second,
        Func<double, string> format, Brush color, Brush comparison, int selected = -1, Action<int>? select = null,
        string firstLabel = "pushes", string secondLabel = "merged")
    {
        plot.Children.Clear();
        if (plot.ActualWidth < 100 || days.Length == 0) return;
        const double left = 52, top = 11, footer = 24, right = 7;
        var width = plot.ActualWidth - left - right;
        var height = plot.Height - top - footer;
        var slot = width / days.Length;
        var max = Math.Max(first.Max() ?? 0, second?.Max() ?? 0);
        var hasValue = first.Any(point => point.HasValue) || second?.Any(point => point.HasValue) == true;
        var axis = max > 0 ? NiceMaximum(max) : 0;
        var ticks = axis <= 0 ? new[] { 0d } : plot.Height >= 200 ? new[] { 0d, .25, .5, .75, 1d } : new[] { 0d, .5, 1d };
        foreach (var tick in ticks)
        {
            var y = top + height - height * tick;
            Place(plot, new Border { Width = width, Height = 1, Background = QuietGrid }, left, y);
            var label = Caption(format(axis * tick));
            label.FontSize = 10;
            label.TextAlignment = TextAlignment.Right;
            label.Width = left - 6;
            Place(plot, label, 0, Math.Max(0, y - 7));
        }
        if (!hasValue)
        {
            var empty = Caption("No values for this metric in this selection.");
            empty.Width = width;
            empty.TextAlignment = TextAlignment.Center;
            Place(plot, empty, left, top + height * .43);
        }

        for (var i = 0; i < days.Length; i++)
        {
            var x = left + i * slot;
            var barWidth = Math.Max(1, Math.Min(plot.Height >= 200 ? 66 : 38, slot * .67));
            var offset = x + (slot - barWidth) / 2;
            if (i == selected)
                Place(plot, new Border { Width = slot, Height = height, Background = QuietGrid, CornerRadius = new CornerRadius(3) }, x, top);
            if (second is null)
            {
                PlotBar(first[i], offset, barWidth, color);
            }
            else
            {
                PlotBar(first[i], offset, barWidth * .45, color);
                PlotBar(second[i], offset + barWidth * .55, barWidth * .45, comparison);
            }

            if (days.Length <= 7 || i == 0 || i == days.Length - 1 || (i % (days.Length <= 30 ? 7 : 21) == 0 && days.Length - i > days.Length / 8))
            {
                var date = days[i].Date!;
                var text = days.Length <= 7 && DateTime.TryParseExact(date, "yyyy-MM-dd", CultureInfo.InvariantCulture, DateTimeStyles.None, out var parsed)
                    ? parsed.ToString("ddd") : ShortDate(date);
                var label = Caption(text);
                label.Width = Math.Min(48, width / 4);
                label.FontSize = 10;
                label.TextAlignment = TextAlignment.Center;
                label.TextWrapping = TextWrapping.NoWrap;
                Place(plot, label, Math.Clamp(x + slot / 2 - label.Width / 2, left, left + width - label.Width), top + height + 6);
            }
            if (!hasValue) continue;
            var target = new Border { Width = slot, Height = height, Background = new SolidColorBrush(Colors.Transparent) };
            var parts = formatValue(first[i]);
            if (second is not null) parts = $"{parts} {firstLabel} · {formatValue(second[i])} {secondLabel}";
            var details = $"{ShortDate(days[i].Date!)} · {parts}";
            ToolTipService.SetToolTip(target, details);
            AutomationProperties.SetName(target, details);
            if (select is not null)
            {
                var index = i;
                target.Tapped += (_, _) => select(index);
            }
            Place(plot, target, x, top);
        }

        string formatValue(double? value) => value is double amount ? format(amount) : "No value";
        void PlotBar(double? value, double x, double w, Brush brush)
        {
            if (value is not double amount) return;
            var tall = amount == 0 ? 1 : Math.Max(2, height * amount / axis);
            Place(plot, new Border { Width = w, Height = tall, Background = brush, CornerRadius = new CornerRadius(2, 2, 0, 0) }, x, top + height - tall);
        }
    }

    private static double NiceMaximum(double max)
    {
        var order = Math.Pow(10, Math.Floor(Math.Log10(max)));
        return new[] { 1d, 2d, 2.5d, 5d, 10d }.First(step => step * order >= max) * order;
    }

    private static void Place(Canvas canvas, FrameworkElement element, double x, double y)
    {
        Canvas.SetLeft(element, x);
        Canvas.SetTop(element, y);
        canvas.Children.Add(element);
    }

    private sealed record Slice(string Label, long Value, Brush Color);

    private void RenderTokenOutcomes(Dashboard snapshot) =>
        DrawDonut(OutcomeChart, [
            new("Useful", snapshot.Bucket.Useful, UsageAccent), new("Marked waste", snapshot.Bucket.Waste, ReviewAccent),
            new("Unreviewed", snapshot.Bucket.Unreviewed, ChartNeutral),
        ], "tokens", "No token outcomes in this selection.");

    private void RenderWorkCharts(Dashboard snapshot)
    {
        DrawDonut(TaskMixChart, [
            new("Useful", snapshot.Tasks.Count(task => task.Category == "useful"), UsageAccent),
            new("Marked waste", snapshot.Tasks.Count(task => task.Category == "waste"), ReviewAccent),
            new("Unreviewed", snapshot.Tasks.Count(task => task.Category == "unreviewed"), ChartNeutral),
        ], "records", "No editor tasks in this selection.");
        DeliveryChart.Children.Clear();
        if (snapshot.PushCount + snapshot.Merged == 0)
        {
            DeliveryChart.Children.Add(Caption("No pushes or merges in this selection."));
            return;
        }
        var plot = new Canvas { Height = 112, HorizontalAlignment = HorizontalAlignment.Stretch };
        var first = snapshot.Daily.Select(day => (double?)day.Pushes).ToArray();
        var second = snapshot.Daily.Select(day => (double?)day.Merges).ToArray();
        plot.SizeChanged += (_, _) => DrawDaily(plot, snapshot.Daily, first, second, Compact, UsageAccent, DeliveryAccent);
        var content = new StackPanel { Spacing = 4 };
        content.Children.Add(plot);
        var legend = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 14 };
        legend.Children.Add(KeyLabel("Pushes", UsageAccent));
        legend.Children.Add(KeyLabel("Merged PRs", DeliveryAccent));
        content.Children.Add(legend);
        DeliveryChart.Children.Add(content);
    }

    private void DrawDonut(Grid host, Slice[] slices, string unit, string empty)
    {
        host.Children.Clear();
        host.ColumnDefinitions.Clear();
        var total = slices.Sum(slice => slice.Value);
        if (total == 0)
        {
            host.Children.Add(Caption(empty));
            return;
        }
        host.ColumnSpacing = 13;
        host.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(100) });
        host.ColumnDefinitions.Add(new ColumnDefinition());
        var pie = new Grid { Height = 100, Width = 100, VerticalAlignment = VerticalAlignment.Center };
        var ring = new Canvas { Width = 100, Height = 100 };
        const double center = 50, radius = 40;
        const double full = 2 * Math.PI;
        var theta = -Math.PI / 2;
        foreach (var slice in slices.Where(slice => slice.Value > 0))
        {
            var sweep = full * slice.Value / total;
            if (sweep >= full - 0.001)
            {
                var circle = new Ellipse { Width = radius * 2, Height = radius * 2, Stroke = slice.Color, StrokeThickness = 12 };
                Place(ring, circle, center - radius, center - radius);
            }
            else
            {
                var figure = new PathFigure { StartPoint = At(theta) };
                figure.Segments.Add(new ArcSegment { Point = At(theta + sweep), Size = new Size(radius, radius), IsLargeArc = sweep > Math.PI, SweepDirection = SweepDirection.Clockwise });
                var geometry = new PathGeometry();
                geometry.Figures.Add(figure);
                ring.Children.Add(new ChartPath { Data = geometry, Stroke = slice.Color, StrokeThickness = 12 });
            }
            theta += sweep;
        }
        Point At(double angle) => new(center + Math.Cos(angle) * radius, center + Math.Sin(angle) * radius);
        pie.Children.Add(ring);
        var middle = new StackPanel { HorizontalAlignment = HorizontalAlignment.Center, VerticalAlignment = VerticalAlignment.Center };
        middle.Children.Add(new TextBlock { Text = Compact(total), FontSize = 16, FontWeight = Microsoft.UI.Text.FontWeights.SemiBold, HorizontalAlignment = HorizontalAlignment.Center });
        var caption = Caption(unit);
        caption.HorizontalAlignment = HorizontalAlignment.Center;
        middle.Children.Add(caption);
        pie.Children.Add(middle);
        host.Children.Add(pie);

        var legend = new StackPanel { Spacing = 5, VerticalAlignment = VerticalAlignment.Center };
        foreach (var slice in slices)
        {
            var row = new Grid { ColumnSpacing = 6 };
            row.ColumnDefinitions.Add(new ColumnDefinition());
            row.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
            row.Children.Add(KeyLabel(slice.Label, slice.Color));
            var value = Caption($"{Compact(slice.Value)} · {(double)slice.Value / total:P0}");
            Grid.SetColumn(value, 1);
            row.Children.Add(value);
            legend.Children.Add(row);
        }
        Grid.SetColumn(legend, 1);
        host.Children.Add(legend);
    }

    private StackPanel KeyLabel(string title, Brush color)
    {
        var label = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 5 };
        label.Children.Add(new Border { Width = 7, Height = 7, CornerRadius = new CornerRadius(2), Background = color, VerticalAlignment = VerticalAlignment.Center });
        label.Children.Add(new TextBlock { Text = title, FontSize = 11, TextTrimming = TextTrimming.CharacterEllipsis, MaxWidth = 133 });
        return label;
    }

    private sealed record Rank(string Label, double Value, double? Second = null);

    private void DrawRank(StackPanel chart, Rank[] ranks, Func<double, string> format, Brush primary, Brush? secondary = null)
    {
        chart.Children.Clear();
        var max = ranks.Select(rank => Math.Max(rank.Value, rank.Second ?? 0)).DefaultIfEmpty(0).Max();
        if (ranks.Length == 0)
        {
            chart.Children.Add(Caption("No values to chart in this selection."));
            return;
        }
        foreach (var rank in ranks)
        {
            var title = new TextBlock { Text = rank.Label, FontSize = 11, TextTrimming = TextTrimming.CharacterEllipsis };
            var row = new Grid { ColumnSpacing = 7 };
            row.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(111) });
            row.ColumnDefinitions.Add(new ColumnDefinition());
            row.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
            row.Children.Add(title);
            var bars = new StackPanel { Spacing = 2, VerticalAlignment = VerticalAlignment.Center };
            bars.Children.Add(RankBar(rank.Value, primary));
            if (rank.Second is double other && secondary is not null) bars.Children.Add(RankBar(other, secondary));
            Grid.SetColumn(bars, 1);
            row.Children.Add(bars);
            var text = Caption(rank.Second is double value ? $"{format(rank.Value)} / {format(value)}" : format(rank.Value));
            text.FontSize = 11;
            Grid.SetColumn(text, 2);
            row.Children.Add(text);
            chart.Children.Add(row);
        }

        Grid RankBar(double value, Brush brush)
        {
            var ratio = max > 0 ? value / max : 0;
            var bar = new Grid { Height = secondary is null ? 7 : 5, Background = QuietGrid, CornerRadius = new CornerRadius(2) };
            bar.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(ratio, GridUnitType.Star) });
            bar.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1 - ratio, GridUnitType.Star) });
            if (ratio > 0) bar.Children.Add(new Border { Background = brush, CornerRadius = new CornerRadius(2) });
            return bar;
        }
    }
}
