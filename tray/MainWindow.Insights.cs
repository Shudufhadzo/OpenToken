using Microsoft.UI;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Automation;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Media;
using System.Globalization;
using Windows.Foundation;
using Windows.UI;

namespace OpenToken;

public sealed partial class MainWindow
{
    private string insight = "resets";
    private bool settingInsights;
    private static readonly Brush Mint = new SolidColorBrush(ColorHelper.FromArgb(255, 82, 233, 186));
    private static readonly Brush Lilac = new SolidColorBrush(ColorHelper.FromArgb(255, 171, 164, 255));
    private static readonly Brush HeroMuted = new SolidColorBrush(ColorHelper.FromArgb(255, 176, 194, 215));
    private static readonly Brush HeroRule = new SolidColorBrush(ColorHelper.FromArgb(64, 176, 194, 215));
    private static readonly Brush HeroText = new SolidColorBrush(Colors.White);
    private static readonly Brush HeroSurface = Fade(ColorHelper.FromArgb(255, 13, 38, 44), ColorHelper.FromArgb(255, 26, 25, 54), horizontal: true);
    private static readonly Brush MintBar = Fade(ColorHelper.FromArgb(255, 117, 253, 202), ColorHelper.FromArgb(255, 17, 135, 127));
    private static readonly Brush LilacBar = Fade(ColorHelper.FromArgb(255, 201, 184, 255), ColorHelper.FromArgb(255, 99, 89, 189));

    private void SelectInsight(SelectorBar sender, SelectorBarSelectionChangedEventArgs args)
    {
        if (sender.SelectedItem?.Tag is not string tag) return;
        insight = tag;
        if (ready && data is not null) RenderInsights(data);
    }

    private void InsightProjectChanged(object sender, SelectionChangedEventArgs args)
    {
        if (!ready || changingFilters || InsightProjectBox.SelectedIndex < 0) return;
        ProjectBox.SelectedIndex = InsightProjectBox.SelectedIndex;
    }

    private void ResetMeterChanged(object sender, SelectionChangedEventArgs args)
    {
        if (!ready || settingInsights || data is null) return;
        settingInsights = true;
        ResetWindowBox.SelectedIndex = -1;
        settingInsights = false;
        RenderInsights(data);
    }

    private void ResetWindowChanged(object sender, SelectionChangedEventArgs args) => InsightFilterChanged();
    private void EfficiencyPersonChanged(object sender, SelectionChangedEventArgs args) => InsightFilterChanged();

    private void InsightFilterChanged()
    {
        if (ready && !settingInsights && data is not null) RenderInsights(data);
    }

    private void RenderInsights(Dashboard snapshot)
    {
        InsightCards.Children.Clear();
        var resets = insight == "resets";
        ResetFilters.Visibility = resets ? Visibility.Visible : Visibility.Collapsed;
        EfficiencyPersonBox.Visibility = resets ? Visibility.Collapsed : Visibility.Visible;
        if (resets) RenderResets(snapshot);
        else RenderEfficiency(snapshot.Efficiency);
    }

    private void RenderResets(Dashboard snapshot)
    {
        var groups = snapshot.Resets ?? [];
        settingInsights = true;
        var group = groups.FirstOrDefault(item => item.Key == Choice(ResetMeterBox)) ?? groups.FirstOrDefault();
        InsightChoices(ResetMeterBox, groups.Select(item => (item.Key, item.Label)), group?.Key);
        if (group is null)
        {
            InsightChoices(ResetWindowBox, [], null);
            settingInsights = false;
            InsightCards.Children.Add(InsightCard("Tokens per reset window",
                Caption("No Codex reset records for these filters.")));
            return;
        }

        var chronological = group.Windows;
        var current = chronological.FirstOrDefault(item => WindowId(item) == Choice(ResetWindowBox)) ?? chronological[^1];
        InsightChoices(ResetWindowBox, chronological.Reverse().Select(item => (WindowId(item), ResetTime(item.Start, "d MMM HH:mm"))), WindowId(current));
        settingInsights = false;
        var limit = wideDashboard ? 14 : 8;
        var selectedIndex = Array.IndexOf(chronological, current);
        var offset = Math.Clamp(selectedIndex - limit / 2, 0, Math.Max(0, chronological.Length - limit));
        var windowSlice = chronological.Skip(offset).Take(limit).ToArray();
        var bars = windowSlice.Select(item => new InsightPoint(ResetTime(item.Start, "d MMM"), item.Tokens, null,
            $"{Compact(item.Tokens)} tokens · {item.Completed:N0} completed turns", item == current, WindowId(item))).ToArray();
        var header = $"{Compact(current.Tokens)} tokens";
        var interval = $"{ResetTime(current.Start, "d MMM HH:mm")} – {ResetTime(current.End, "d MMM HH:mm")} · {current.Status}";
        var usage = $"Observed {ResetTime(current.LastSeen, "d MMM HH:mm")}";
        var hero = ChartHero("Tokens per reset window", header, interval, bars, Compact, null, ChooseResetBar);
        InsightCards.Children.Add(hero);

        var metrics = new Grid { ColumnSpacing = 8, RowSpacing = 8 };
        metrics.Children.Add(InsightCard("Last recorded allowance used", InsightNumber($"{current.Used:0.#}%"), Caption(usage)));
        metrics.Children.Add(InsightCard("Completed Codex turns", InsightNumber(current.Completed.ToString("N0")),
            Caption(current.Completed > 0 ? $"{Compact((double)current.Tokens / current.Completed)} recorded tokens per completion in the window" : "No completed turns in this selection.")));
        ArrangeCards(metrics, 2);
        InsightCards.Children.Add(metrics);

        var details = new Grid { ColumnSpacing = 12, RowSpacing = 12 };
        details.Children.Add(InsightRanks("Allowance usage by window", windowSlice.Select(item =>
            new Rank(ResetTime(item.Start, "d MMM HH:mm"), item.Used)).ToArray(), value => $"{value:0.#}%", UsageAccent,
            "Last account snapshot per window. The project filter applies to local tokens and turns."));
        details.Children.Add(InsightRanks("Completed turns by window", windowSlice.Select(item =>
            new Rank(ResetTime(item.Start, "d MMM HH:mm"), item.Completed)).ToArray(), value => value.ToString("N0"), DeliveryAccent));
        details.Children.Add(InsightRanks("Tokens by project", current.Projects.Take(8).Select(item =>
            new Rank(item.Label, item.Tokens)).ToArray(), Compact, UsageAccent, "For the selected reset window."));
        details.Children.Add(InsightCard("Coverage",
            Caption("OpenToken uses Codex's reported reset times to estimate when each period starts and ends."),
            Caption($"{Compact(group.UnallocatedTokens)} local tokens in these dates could not be matched to a reset period.")));
        ArrangeCards(details, wideDashboard ? 2 : 1);
        InsightCards.Children.Add(details);
    }

    private void RenderEfficiency(EfficiencyReport? report)
    {
        var all = report?.Engineers ?? [];
        var selected = Choice(EfficiencyPersonBox);
        if (!all.Any(person => person.Label == selected)) selected = "";
        settingInsights = true;
        InsightChoices(EfficiencyPersonBox, new[] { ("", "All engineers") }.Concat(all.Select(person => (person.Label, person.Label))), selected);
        settingInsights = false;
        var engineers = selected.Length > 0 ? all.Where(person => person.Label == selected).ToArray() : all;
        var comparable = engineers.Where(person => person.Rate.HasValue && person.HighRate.HasValue).ToArray();
        var comparedTotals = comparable.Sum(person => person.ComparableTokens);
        var benchmark = comparable.Sum(person => person.Benchmark);
        var actual = comparable.Sum(person => person.Cost);
        var delta = benchmark > 0 ? actual / benchmark - 1 : (double?)null;
        var headline = delta is double amount ? $"{amount:+0%;-0%;0%} vs High" : "Not enough High-effort data";
        var caption = comparedTotals > 0
            ? $"{Compact(comparedTotals)} of {Compact(engineers.Sum(person => person.Tokens))} tokens compared · Estimated at API prices"
            : "Compare costs once there are enough turns at High reasoning effort.";
        var bars = comparable.Take(wideDashboard ? 8 : 5).Select(person => new InsightPoint(person.Label, person.Rate ?? 0,
            person.HighRate, $"{ChartCost(person.Rate)} actual · {ChartCost(person.HighRate)} High / 1M tokens")).ToArray();
        InsightCards.Children.Add(ChartHero("Cost per million tokens", headline, caption, bars, value => ChartCost(value),
            ("Actual", "High baseline"), null));

        var metrics = new Grid { ColumnSpacing = 8, RowSpacing = 8 };
        metrics.Children.Add(InsightCard("Estimated cost of compared tokens", InsightNumber(comparedTotals > 0 ? ChartCost(actual) : "—"),
            Caption(comparedTotals > 0 ? $"{ChartCost(benchmark)} at the usual cost of High-effort turns" : "No cost estimates to compare.")));
        metrics.Children.Add(InsightCard("Completed turns in comparison", InsightNumber(comparedTotals > 0 ? comparable.Sum(person => person.Completed).ToString("N0") : "—"),
            Caption(comparedTotals > 0 ? $"About {comparable.Sum(person => person.Expected ?? 0):N1} expected at High" : "Not enough High-effort turns to compare completions.")));
        ArrangeCards(metrics, 2);
        InsightCards.Children.Add(metrics);

        var details = new Grid { ColumnSpacing = 12, RowSpacing = 12 };
        details.Children.Add(InsightRanks("Completed turns vs High baseline", comparable.Take(8).Select(person =>
            new Rank(person.Label, person.Completed, person.Expected)).ToArray(), value => value.ToString("0.#"),
            UsageAccent, "How many turns finished compared with High at the same token use.", DeliveryAccent));
        var models = report?.Models ?? [];
        details.Children.Add(InsightRanks("Estimated cost by model", models.Where(model => model.Rate.HasValue).Take(8).Select(model =>
            new Rank(model.Label, model.Rate ?? 0, model.HighRate)).ToArray(), value => ChartCost(value),
            UsageAccent, "Estimated cost per million tokens in the selected period.", DeliveryAccent));
        var coverage = new Grid();
        DrawDonut(coverage, [new("Included", comparedTotals, UsageAccent),
            new("Not enough data", engineers.Sum(person => person.Tokens) - comparedTotals, ChartNeutral)],
            "tokens", "No usage in this selection.");
        details.Children.Add(InsightCard("Benchmark coverage", coverage));
        var profiles = new Grid();
        var slices = engineers.GroupBy(person => person.Profile).Select(group => new Slice(group.Key, group.LongCount(), group.Key switch
        {
            "Efficient" => UsageAccent,
            "Power usage" => DeliveryAccent,
            "Potential waste" => ReviewAccent,
            "Near baseline" => ChartGold,
            _ => ChartNeutral,
        })).OrderByDescending(slice => slice.Value).ToArray();
        DrawDonut(profiles, slices, "engineers", "No usage profiles in this selection.");
        details.Children.Add(InsightCard("Profile mix", profiles));
        var people = new StackPanel { Spacing = 7 };
        Fill(people, engineers.Take(12).Select(person => Row(person.Label,
            $"{Compact(person.Tokens)} tokens · {person.Completed:N0} comparable turns", person.Profile)), "No usage for this selection.");
        var profile = InsightCard("Usage profiles", people,
            Caption("A profile needs at least 1 million tokens to compare, 80% of usage covered, and 3 expected completions."),
            Caption("Efficient and Power usage both finish at least 75% of expected turns. Efficient costs over 10% less than High. Power usage costs over 10% more. Higher cost with fewer finished turns shows Potential waste."));
        details.Children.Add(profile);
        var prices = new StackPanel { Spacing = 8 };
        Fill(prices, models.Take(12).Select(model => Row(model.Label, PricingLabel(model),
            model.HighRate is double high ? $"{ChartCost(high)} High" : $"{model.HighTurns:N0} High turns")), "No usage for this selection.");
        details.Children.Add(InsightCard("Model pricing", prices,
            Caption("Standard prices in USD per million tokens. The High estimate needs 5 High-effort turns with a known price. To compare completed work, at least 3 need to be finished.")));
        ArrangeCards(details, wideDashboard ? 2 : 1);
        InsightCards.Children.Add(details);
    }

    private static string PricingLabel(EfficiencyModel model) => model.Tariff is { Length: >= 3 } rates
        ? $"{ChartCost(rates[0])} input · {ChartCost(rates[1])} cached · {ChartCost(rates[2])} output"
        : "No standard rate on file";

    private Border InsightRanks(string title, Rank[] values, Func<double, string> format, Brush accent, string note = "", Brush? reference = null)
    {
        var chart = new StackPanel { Spacing = 8 };
        DrawRank(chart, values, format, accent, reference);
        var card = InsightCard(title, chart);
        if (reference is not null && values.Any(value => value.Second.HasValue) && card.Child is StackPanel layout)
        {
            var legend = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 12 };
            legend.Children.Add(KeyLabel("Actual", accent));
            legend.Children.Add(KeyLabel("High baseline", reference));
            layout.Children.Add(legend);
        }
        if (note.Length > 0 && card.Child is StackPanel body) body.Children.Add(Caption(note));
        return card;
    }

    private Border InsightCard(string title, params FrameworkElement[] content)
    {
        var stack = new StackPanel { Spacing = 10 };
        stack.Children.Add(new TextBlock { Text = title, FontSize = 16, FontWeight = Microsoft.UI.Text.FontWeights.SemiBold, TextWrapping = TextWrapping.Wrap });
        foreach (var child in content) stack.Children.Add(child);
        return new Border { Style = (Style)Layout.Resources["Card"], Child = stack, VerticalAlignment = VerticalAlignment.Top };
    }

    private static TextBlock InsightNumber(string text) => new()
    {
        Text = text, FontSize = 24, FontWeight = Microsoft.UI.Text.FontWeights.SemiBold, TextWrapping = TextWrapping.Wrap,
    };

    private sealed record InsightPoint(string Label, double Value, double? Reference, string Detail, bool Selected = false, string? Key = null);

    private Border ChartHero(string title, string value, string note, InsightPoint[] bars, Func<double, string> format,
        (string Actual, string Reference)? legends, Action<string>? select)
    {
        var stack = new StackPanel { Spacing = 8 };
        stack.Children.Add(HeroLabel(title, 15, Mint));
        var number = InsightNumber(value);
        number.Foreground = HeroText;
        number.FontSize = wideDashboard ? 36 : 28;
        stack.Children.Add(number);
        stack.Children.Add(HeroLabel(note, 12, HeroMuted));
        if (bars.Length > 0)
        {
            var plot = new Canvas { Height = wideDashboard ? 196 : 144, HorizontalAlignment = HorizontalAlignment.Stretch };
            plot.SizeChanged += (_, _) => DrawInsightBars(plot, bars, format, select);
            stack.Children.Add(plot);
        }
        if (legends is { } legend)
        {
            var keys = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 16 };
            keys.Children.Add(HeroLabel($"●  {legend.Actual}", 12, Mint));
            keys.Children.Add(HeroLabel($"●  {legend.Reference}", 12, Lilac));
            stack.Children.Add(keys);
        }
        return new Border { Background = HeroSurface, CornerRadius = new CornerRadius(16),
            BorderBrush = HeroRule, BorderThickness = new Thickness(1), Padding = new Thickness(wideDashboard ? 22 : 14), Child = stack };
    }

    private void DrawInsightBars(Canvas plot, InsightPoint[] bars, Func<double, string> format, Action<string>? select)
    {
        plot.Children.Clear();
        if (plot.ActualWidth < 115) return;
        const double left = 62, top = 12;
        var width = plot.ActualWidth - left - 4;
        var height = plot.Height - top - 27;
        var maximum = bars.Max(bar => Math.Max(bar.Value, bar.Reference ?? 0));
        var ceiling = maximum > 0 ? NiceMaximum(maximum) : 0;
        foreach (var tick in ceiling > 0 ? new[] { 0d, .5, 1d } : new[] { 0d })
        {
            var y = top + height * (1 - tick);
            var label = HeroLabel(format(tick * ceiling), 10, HeroMuted);
            label.Width = left - 8;
            label.TextAlignment = TextAlignment.Right;
            label.TextWrapping = TextWrapping.NoWrap;
            Place(plot, label, 0, y - 7);
            Place(plot, new Border { Height = 1, Width = width, Background = HeroRule }, left, y);
        }
        var slot = width / bars.Length;
        for (var i = 0; i < bars.Length; i++)
        {
            var bar = bars[i];
            var x = left + slot * i;
            var barWidth = Math.Min(62, slot * .7);
            var offset = x + (slot - barWidth) / 2;
            if (bar.Selected) Place(plot, new Border { Width = slot, Height = height, Background = HeroRule, CornerRadius = new CornerRadius(5) }, x, top);
            DrawBar(bar.Value, offset, bar.Reference.HasValue ? barWidth * .46 : barWidth, MintBar);
            if (bar.Reference is double reference) DrawBar(reference, offset + barWidth * .54, barWidth * .46, LilacBar);
            var label = HeroLabel(bar.Label, 10, bar.Selected ? HeroText : HeroMuted);
            label.Width = slot;
            label.TextAlignment = TextAlignment.Center;
            label.TextWrapping = TextWrapping.NoWrap;
            label.TextTrimming = TextTrimming.CharacterEllipsis;
            Place(plot, label, x, top + height + 7);
            var target = new Border { Width = slot, Height = height, Background = new SolidColorBrush(Colors.Transparent) };
            var detail = $"{bar.Label} · {bar.Detail}";
            AutomationProperties.SetName(target, detail);
            ToolTipService.SetToolTip(target, detail);
            if (select is not null && bar.Key is string key) target.Tapped += (_, _) => select(key);
            Place(plot, target, x, top);
        }

        void DrawBar(double value, double x, double barWidth, Brush brush)
        {
            var h = ceiling <= 0 ? 1 : Math.Max(1, height * value / ceiling);
            var y = top + height - h;
            if (h > 2)
                Place(plot, new Border { Width = barWidth + 6, Height = h, Background = brush, Opacity = .18, CornerRadius = new CornerRadius(5) }, x - 3, y);
            Place(plot, new Border { Width = Math.Max(1, barWidth), Height = h, Background = brush, CornerRadius = new CornerRadius(4, 4, 0, 0) }, x, y);
        }
    }

    private static TextBlock HeroLabel(string value, double fontSize, Brush foreground) => new()
    {
        Text = value, FontSize = fontSize, Foreground = foreground, TextWrapping = TextWrapping.Wrap,
    };

    private static LinearGradientBrush Fade(Color start, Color end, bool horizontal = false)
    {
        var brush = new LinearGradientBrush { StartPoint = new Point(0, 0), EndPoint = horizontal ? new Point(1, 1) : new Point(0, 1) };
        brush.GradientStops.Add(new GradientStop { Color = start, Offset = 0 });
        brush.GradientStops.Add(new GradientStop { Color = end, Offset = 1 });
        return brush;
    }

    private static void InsightChoices(ComboBox box, IEnumerable<(string Key, string Label)> choices, string? selected)
    {
        var items = choices.ToArray();
        if (box.Items.Count == items.Length && box.Items.OfType<ComboBoxItem>().Zip(items)
            .All(pair => (string)pair.First.Tag == pair.Second.Key && (string)pair.First.Content == pair.Second.Label)
            && (box.SelectedItem is null ? selected is null : Choice(box) == selected)) return;
        box.Items.Clear();
        foreach (var item in items) box.Items.Add(new ComboBoxItem { Tag = item.Key, Content = item.Label });
        box.SelectedItem = box.Items.OfType<ComboBoxItem>().FirstOrDefault(item => (string)item.Tag == selected);
        box.IsEnabled = items.Length > 0;
    }

    private static string WindowId(ResetWindow item) => item.Start.ToString(CultureInfo.InvariantCulture);

    private void ChooseResetBar(string key)
    {
        ResetWindowBox.SelectedItem = ResetWindowBox.Items.OfType<ComboBoxItem>().FirstOrDefault(item => (string)item.Tag == key);
        ResetWindowBox.Focus(FocusState.Programmatic);
    }

    private string ResetTime(long epoch, string format)
    {
        var time = DateTimeOffset.FromUnixTimeMilliseconds(epoch);
        if (data?.Settings?.Timezone is not { Length: > 0 } id) return time.ToLocalTime().ToString(format);
        try { return TimeZoneInfo.ConvertTime(time, TimeZoneInfo.FindSystemTimeZoneById(id)).ToString(format); }
        catch (TimeZoneNotFoundException) { return time.ToLocalTime().ToString(format); }
        catch (InvalidTimeZoneException) { return time.ToLocalTime().ToString(format); }
    }
}
