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
        var summary = report.DailySummary;
        var connected = HasDelivery(report);
        Highlights.Children[0].Visibility = report.Daily.Length > 1 ? Visibility.Visible : Visibility.Collapsed;
        if (report.Daily.Length > 1) RenderChanges(report);
        RenderReviewCoverage(report);
        RenderTokenOutcomes(report);
        CostBreakdown.Children.Clear();
        CostBreakdown.Children.Add(Row("Cost per task", $"{summary.PricedTasks:N0} of {summary.Completed:N0} tasks priced", ChartCost(summary.CostPerTask)));
        CostBreakdown.Children.Add(Row("Tokens per task", $"{summary.TasksWithUsage:N0} tasks with recorded usage", TrendTokensPerTask.Text));
        CostBreakdown.Children.Add(Row("Cost per million", "Across priced tokens", ChartCost(report.PricedPerMillion)));
        if (connected)
        {
            CostBreakdown.Children.Add(Row("Cost per merged PR", $"{summary.PricedMerges:N0} of {summary.Merges:N0} merges priced", ChartCost(summary.CostPerMerge)));
            CostBreakdown.Children.Add(Row("Median time to merge", $"Opened to merged · {info.TimedMerges:N0} PRs", Duration(info.MedianMergeHours * 3600000)));
        }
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
        var total = report.Totals.LocalTokens;
        var reviewed = report.Bucket.Useful + report.Bucket.Waste;
        ReviewTrack.Children.Clear();
        ReviewTrack.Children.Add(Track(total > 0 ? (double)reviewed / total : 0, UsageAccent));
        ReviewCoverage.Text = total == 0 ? "No recorded tokens for these filters."
            : $"{(double)reviewed / total:P0} of local tokens reviewed · {info.Pending:N0} completed {(info.Pending == 1 ? "task" : "tasks")} awaiting review";
        var candidate = report.Tasks.FirstOrDefault(task => task.Id == info.ReviewId);
        NextReview.Visibility = candidate is null ? Visibility.Collapsed : Visibility.Visible;
        if (candidate is null) return;
        var title = "Review largest task  →";
        NextReview.Content = Row(title, $"{candidate.Title} · {Compact(info.ReviewTokens)} tokens");
        AutomationProperties.SetName(NextReview, $"Review {candidate.Title}, {info.ReviewTokens:N0} tokens");
    }

    private void ReviewNext(object sender, RoutedEventArgs args)
    {
        if (data?.Tasks.FirstOrDefault(task => task.Id == data.Insights.ReviewId) is not { } task) return;
        Navigate("tasks");
        OpenReview(task);
    }
}
