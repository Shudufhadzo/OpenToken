using Microsoft.UI.Text;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Automation;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Media;
using Microsoft.UI.Xaml.Shapes;
using Windows.Foundation;

namespace OpenToken;

public sealed partial class MainWindow
{
    private static bool HasDelivery(Dashboard report) => !string.IsNullOrEmpty(report.Settings.GithubLogin)
        || report.Settings.Repositories.Length > 0 || report.Delivery.Length > 0;

    private void RenderProductivity(Dashboard report)
    {
        var info = report.Insights;
        var total = report.Totals;
        var summary = report.DailySummary;
        var connected = HasDelivery(report);
        var daily = report.Daily;
        var mergeTime = info.MedianMergeHours is double hours
            ? hours < 1 ? $"{hours * 60:0} min" : hours < 24 ? $"{hours:0.#} h" : $"{hours / 24:0.#} d"
            : null;
        OverviewMetrics.Children.Clear();
        AddMetric("Completed tasks", $"{summary.Completed:N0}", $"{info.ActiveDays} of {daily.Length} days with completions",
            daily.Select(day => (double)day.Completed), UsageAccent);
        if (connected)
        {
            var detail = report.GithubPending ? "Syncing GitHub…" : report.GithubPartial ? "Partial data · See Sources"
                : $"{report.PushCount:N0} observed pushes" + (mergeTime is not null && wideDashboard ? $" · {mergeTime} median merge" : "");
            AddMetric("Merged PRs", report.GithubPending || (report.GithubPartial && report.Merged == 0)
                    ? "—" : $"{report.Merged:N0}", detail, daily.Select(day => (double)day.Merges), DeliveryAccent);
        }
        else
        {
            AddMetric("Tokens per task", summary.TokensPerTask is double average ? Compact(average) : "—",
                $"{summary.TasksWithUsage:N0} tasks with usage", daily.Select(day => day.TokensPerTask ?? 0), DeliveryAccent);
        }
        AddMetric("Total tokens", Compact(total.Tokens), $"{Compact(total.Cached)} cached input",
            daily.Select(day => (double)day.Tokens), ChartGold);
        AddMetric("Estimated cost", total.PricedTokens > 0 ? ChartCost(total.Cost) : "—",
            total.Tokens > 0 ? $"{(double)total.PricedTokens / total.Tokens:P0} of tokens priced" : "No usage recorded",
            daily.Select(day => day.EstimatedCost ?? 0), ReviewAccent);
        ArrangeCards(OverviewMetrics, wideDashboard ? 4 : 2);
        RenderDistribution(report);
        RenderChanges(report);
        RenderReviewCoverage(report);
        RenderTokenOutcomes(report);
        CostBreakdown.Children.Clear();
        CostBreakdown.Children.Add(Row("Cost per task", $"{summary.PricedTasks:N0} of {summary.Completed:N0} tasks priced", ChartCost(summary.CostPerTask)));
        CostBreakdown.Children.Add(Row("Tokens per task", $"{summary.TasksWithUsage:N0} tasks with recorded usage", TrendTokensPerTask.Text));
        CostBreakdown.Children.Add(Row("Cost per million", "Across priced tokens", ChartCost(report.PricedPerMillion)));
        if (connected)
        {
            CostBreakdown.Children.Add(Row("Cost per merged PR", $"{summary.PricedMerges:N0} of {summary.Merges:N0} merges priced", ChartCost(summary.CostPerMerge)));
            CostBreakdown.Children.Add(Row("Median time to merge", $"Opened to merged · {info.TimedMerges:N0} PRs", mergeTime ?? "—"));
        }
    }

    private void AddMetric(string label, string value, string note, IEnumerable<double> series, Brush accent)
    {
        var body = new StackPanel { Spacing = 3 };
        var heading = Caption(label);
        heading.FontWeight = FontWeights.SemiBold;
        heading.FontSize = 13;
        body.Children.Add(heading);
        var numbers = new Grid { ColumnSpacing = 6 };
        numbers.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        numbers.ColumnDefinitions.Add(new ColumnDefinition());
        var number = new TextBlock { Text = value, FontWeight = FontWeights.SemiBold, FontSize = wideDashboard ? 28 : 22 };
        numbers.Children.Add(number);
        var values = series.ToArray();
        var peak = values.DefaultIfEmpty(0).Max();
        if (wideDashboard && peak > 0 && values.Length > 1)
        {
            var line = new Polyline { Stroke = accent, StrokeThickness = 2.3, StrokeLineJoin = PenLineJoin.Round };
            for (var i = 0; i < values.Length; i++)
                line.Points.Add(new Point(2 + 80d * i / (values.Length - 1), 25 - 22 * values[i] / peak));
            var plot = new Canvas { Width = 84, Height = 28 };
            plot.Children.Add(line);
            var spark = new Viewbox { MaxWidth = 82, MaxHeight = 28, Child = plot, HorizontalAlignment = HorizontalAlignment.Right };
            ToolTipService.SetToolTip(spark, $"Daily {label.ToLowerInvariant()}");
            Grid.SetColumn(spark, 1);
            numbers.Children.Add(spark);
        }
        body.Children.Add(numbers);
        body.Children.Add(Caption(note));
        var card = new Border { Style = (Style)Layout.Resources["Card"], Child = body, Padding = new Thickness(wideDashboard ? 15 : 11, 10, 12, 11) };
        AutomationProperties.SetName(card, $"{label}, {value}, {note}");
        OverviewMetrics.Children.Add(card);
    }

    private void RenderDistribution(Dashboard report)
    {
        var byTask = report.Completed > 0;
        var choices = report.Projects.Select(project => (project.Label, Value: byTask ? project.Completed : project.Tokens))
            .Where(item => item.Value > 0).OrderByDescending(item => item.Value).ToArray();
        DistributionTitle.Text = byTask ? "Tasks by project" : "Tokens by project";
        Brush[] colors = [UsageAccent, DeliveryAccent, ChartGold, ReviewAccent];
        var slices = choices.Take(colors.Length).Select((item, i) => new Slice(item.Label, item.Value, colors[i])).ToList();
        if (choices.Length > colors.Length)
            slices.Add(new Slice("Other projects", choices.Skip(colors.Length).Sum(item => item.Value), ChartNeutral));
        DrawDonut(Distribution, slices.ToArray(), byTask ? "tasks" : "tokens",
            "Completed tasks and recorded token use will appear here.", feature: true);
    }

    private void RenderChanges(Dashboard report)
    {
        var earlier = report.Insights.Earlier;
        var recent = report.Insights.Recent;
        PeriodLabel.Text = $"{ShortDate(earlier.Start)} – {ShortDate(earlier.End)}  →  {ShortDate(recent.Start)} – {ShortDate(recent.End)}  ·  Excludes today";
        PeriodRows.Children.Clear();
        AddChange("Completed tasks", earlier.Completed, recent.Completed, UsageAccent);
        if (HasDelivery(report) && !report.GithubPartial && !report.GithubPending)
            AddChange("Merged PRs", earlier.Merges, recent.Merges, DeliveryAccent);
        AddChange("Cost per task", earlier.CostPerTask, recent.CostPerTask, ChartGold, true);
    }

    private void AddChange(string label, double? before, double? after, Brush accent, bool money = false)
    {
        string Format(double? v) => money ? ChartCost(v) : v?.ToString("N0") ?? "—";
        var row = new Grid { ColumnSpacing = 9 };
        row.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(106) });
        row.ColumnDefinitions.Add(new ColumnDefinition());
        row.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        row.Children.Add(Caption(label));
        var max = Math.Max(before ?? 0, after ?? 0);
        var bars = new StackPanel { Spacing = 3, VerticalAlignment = VerticalAlignment.Center };
        bars.Children.Add(Track(max > 0 ? (before ?? 0) / max : 0, ChartNeutral));
        bars.Children.Add(Track(max > 0 ? (after ?? 0) / max : 0, accent));
        Grid.SetColumn(bars, 1);
        row.Children.Add(bars);
        var change = $"{Format(before)}  →  {Format(after)}";
        var values = new TextBlock { Text = change, FontSize = 12, FontWeight = FontWeights.SemiBold };
        Grid.SetColumn(values, 2);
        row.Children.Add(values);
        AutomationProperties.SetName(row, $"{label}, {Format(before)} to {Format(after)}");
        PeriodRows.Children.Add(row);
    }

    private static Grid Track(double fraction, Brush color)
    {
        var track = new Grid { Height = 5, CornerRadius = new CornerRadius(3), Background = QuietGrid };
        track.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(fraction, GridUnitType.Star) });
        track.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1 - fraction, GridUnitType.Star) });
        if (fraction > 0) track.Children.Add(new Border { Background = color, CornerRadius = new CornerRadius(3) });
        return track;
    }

    private void RenderReviewCoverage(Dashboard report)
    {
        var info = report.Insights;
        var total = report.Totals.Tokens;
        var reviewed = report.Bucket.Useful + report.Bucket.Waste;
        ReviewTrack.Children.Clear();
        ReviewTrack.Children.Add(Track(total > 0 ? (double)reviewed / total : 0, UsageAccent));
        ReviewCoverage.Text = total == 0 ? "No recorded tokens for these filters."
            : $"{(double)reviewed / total:P0} of tokens reviewed · {info.Pending:N0} completed {(info.Pending == 1 ? "task" : "tasks")} awaiting review";
        var candidate = report.Tasks.FirstOrDefault(task => task.Id == info.ReviewId);
        NextReview.Visibility = candidate is null ? Visibility.Collapsed : Visibility.Visible;
        if (candidate is null) return;
        var title = "Review largest unreviewed task  →";
        NextReview.Content = Row(title, $"{candidate.Title} · {Compact(info.ReviewTokens)} tokens");
        AutomationProperties.SetName(NextReview, $"Review {candidate.Title}, {info.ReviewTokens:N0} tokens");
    }

    private void ReviewNext(object sender, RoutedEventArgs args)
    {
        if (data?.Tasks.FirstOrDefault(task => task.Id == data.Insights.ReviewId) is not { } task) return;
        Sections.SelectedItem = TasksTab;
        OpenReview(task);
    }
}
