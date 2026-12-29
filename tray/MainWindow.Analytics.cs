using Microsoft.UI;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Automation;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Media;
using Windows.System;

namespace OpenToken;

public sealed partial class MainWindow
{
    private const int ReportPageSize = 6;
    private static readonly SolidColorBrush UsageAccent = new(ColorHelper.FromArgb(255, 47, 137, 110));
    private static readonly SolidColorBrush DeliveryAccent = new(ColorHelper.FromArgb(255, 96, 113, 183));
    private int projectLimit = ReportPageSize, editorCostLimit = ReportPageSize, mergeCostLimit = ReportPageSize;
    private int mergeDetailLimit = ReportPageSize, engineerLimit = ReportPageSize;

    private void RenderEngineers(Dashboard snapshot)
    {
        RenderProjects(snapshot);
        RenderMergeCosts(snapshot.MergeCosts);
        var output = snapshot.Engineers.Where(engineer => engineer.Completed + engineer.Merged > 0).Take(5)
            .Select(engineer => new Rank(engineer.Label, engineer.Completed, engineer.Merged)).ToArray();
        DrawRank(EngineerOutputChart, output, Compact, UsageAccent, DeliveryAccent);
        if (output.Length > 0)
        {
            var legend = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 14, Margin = new Thickness(0, 4, 0, 0) };
            legend.Children.Add(KeyLabel("Editor tasks", UsageAccent));
            legend.Children.Add(KeyLabel("Merged PRs", DeliveryAccent));
            EngineerOutputChart.Children.Add(legend);
        }
        Fill(EngineerRows, snapshot.Engineers.Take(engineerLimit).Select(engineer => Row(engineer.Label,
            $"{engineer.Completed:N0} editor tasks · {engineer.Merged:N0} merged · {(snapshot.GithubPushUnavailable || snapshot.GithubPending ? "—" : engineer.Pushes.ToString("N0"))} pushes · {Compact(engineer.Tokens)} tokens",
            engineer.PricedTokens > 0 ? Currency(engineer.Cost) : "—")), "No engineer activity in this selection.");
        MoreEngineers.Visibility = More(engineerLimit, snapshot.Engineers.Length);
    }

    private void RenderProjects(Dashboard snapshot)
    {
        var projects = snapshot.Projects.Where(project => project.Tokens > 0).ToArray();
        Brush[] palette = [UsageAccent, DeliveryAccent, ChartGold, ReviewAccent];
        var slices = projects.Take(palette.Length).Select((project, i) => new Slice(project.Label, project.Tokens, palette[i])).ToList();
        if (projects.Length > palette.Length) slices.Add(new Slice("Other projects", projects.Skip(palette.Length).Sum(project => project.Tokens), ChartNeutral));
        DrawDonut(ProjectShareChart, slices.ToArray(), "tokens", "No recorded tokens for this selection.");
        Fill(ProjectRows, projects.Take(projectLimit).Select(project =>
        {
            var share = snapshot.Totals.LocalTokens > 0 ? (double)project.Tokens / snapshot.Totals.LocalTokens : 0;
            var price = project.PricedTokens == 0 ? "Cost unavailable" : $"{Currency(project.Cost)} · {(double)project.PricedTokens / project.Tokens:P0} priced";
            var kind = project.Kind == "workspace" ? "Workspace · " : "";
            return Row(project.Label, kind + price, $"{Compact(project.Tokens)} · {share:P0}");
        }), "No recorded tokens for this selection.");
        MoreProjects.Visibility = More(projectLimit, projects.Length);

        var taskProjects = snapshot.Projects.Where(project => project.Completed > 0)
            .OrderByDescending(project => project.AverageTaskCost ?? -1).ThenByDescending(project => project.Completed).ToArray();
        DrawRank(EditorCostChart, taskProjects.Where(project => project.AverageTaskCost.HasValue).Take(5)
            .Select(project => new Rank(project.Label, project.AverageTaskCost!.Value)).ToArray(), value => ChartCost(value), UsageAccent);
        Fill(EditorCostRows, taskProjects.Take(editorCostLimit).Select(project => Row(
            project.Label, $"{project.PricedTasks:N0} of {project.Completed:N0} tasks priced", DisplayCost(project.AverageTaskCost))),
            "Completed editor tasks with token usage will appear here.");
        MoreEditorCosts.Visibility = More(editorCostLimit, taskProjects.Length);
    }

    private void RenderMergeCosts(MergeCosts costs)
    {
        MergeAverage.Text = DisplayCost(costs.Average);
        MergeCoverage.Text = costs.Merged > 0
            ? $"{costs.Priced:N0} of {costs.Merged:N0} merged PRs priced. Estimates use confirmed task links and recorded usage through the merge."
            : "Merged pull requests will appear here when your GitHub account has activity in this selection.";
        DrawRank(MergeCostChart, costs.Engineers.Where(engineer => engineer.Average.HasValue).Take(5)
            .Select(engineer => new Rank(engineer.Label, engineer.Average!.Value)).ToArray(), value => ChartCost(value), DeliveryAccent);
        Fill(MergeCostRows, costs.Engineers.Take(mergeCostLimit).Select(engineer => Row(
            engineer.Label, $"{engineer.Priced:N0} of {engineer.Merged:N0} merges priced", DisplayCost(engineer.Average))),
            "No merged pull requests in this selection.");
        MoreMergeCosts.Visibility = More(mergeCostLimit, costs.Engineers.Length);
        Fill(MergeDetailRows, costs.PullRequests.Take(mergeDetailLimit).Select(MergeDetail), "No pull requests to inspect.");
        MoreMergeDetails.Visibility = More(mergeDetailLimit, costs.PullRequests.Length);
    }

    private FrameworkElement MergeDetail(MergedPullRequest pr)
    {
        var status = pr.CostStatus switch
        {
            "priced" => $"{Compact(pr.Tokens)} linked tokens",
            "partial" => $"{(double)pr.PricedTokens / pr.Tokens:P0} of linked tokens priced",
            "unpriced" => $"{Compact(pr.Tokens)} linked tokens · rates unavailable",
            "no-usage" => "Linked · usage unavailable",
            _ => "Task link needed",
        };
        var value = pr.CostStatus == "partial" ? $"{DisplayCost(pr.Cost)} partial" : DisplayCost(pr.Cost);
        var label = Row($"#{pr.Number} {pr.Title}", $"{pr.Repository} · {pr.Engineer}\n{status}", value);
        if (!Uri.TryCreate(pr.Url, UriKind.Absolute, out var uri) || uri.Scheme != Uri.UriSchemeHttps || uri.Host != "github.com") return label;
        var action = new Button { Content = label, HorizontalAlignment = HorizontalAlignment.Stretch, HorizontalContentAlignment = HorizontalAlignment.Stretch };
        AutomationProperties.SetName(action, $"Open pull request {pr.Number}, {pr.Title}, {status}");
        action.Click += async (_, _) => await Launcher.LaunchUriAsync(uri);
        return action;
    }

    private static Visibility More(int limit, int count) => limit < count ? Visibility.Visible : Visibility.Collapsed;
    private static string DisplayCost(double? value) => value is double amount ? Currency(amount) : "—";
    private void ShowMoreProjects(object sender, RoutedEventArgs args) { projectLimit += ReportPageSize; if (data is { } snapshot) RenderProjects(snapshot); }
    private void ShowMoreEditorCosts(object sender, RoutedEventArgs args) { editorCostLimit += ReportPageSize; if (data is { } snapshot) RenderProjects(snapshot); }
    private void ShowMoreMergeCosts(object sender, RoutedEventArgs args) { mergeCostLimit += ReportPageSize; if (data is { } snapshot) RenderMergeCosts(snapshot.MergeCosts); }
    private void ShowMoreMergeDetails(object sender, RoutedEventArgs args) { mergeDetailLimit += ReportPageSize; if (data is { } snapshot) RenderMergeCosts(snapshot.MergeCosts); }
    private void ShowMoreEngineers(object sender, RoutedEventArgs args) { engineerLimit += ReportPageSize; if (data is { } snapshot) RenderEngineers(snapshot); }
}
