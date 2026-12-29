using Microsoft.UI;
using Microsoft.UI.Text;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Automation;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Media;
using Microsoft.UI.Xaml.Shapes;
using Windows.Foundation;
using Windows.System;

namespace OpenToken;

public sealed partial class MainWindow
{
    private static SolidColorBrush Ink(byte r, byte g, byte b, byte a = 255) => new(ColorHelper.FromArgb(a, r, g, b));
    private static readonly Brush Sky = Ink(108, 190, 255);
    private static readonly Brush Coral = Ink(255, 140, 129);
    private static readonly Brush Muted = Ink(157, 174, 194);
    private static readonly Brush Paper = Ink(237, 244, 251);
    private static readonly Brush Edge = Ink(42, 53, 67);
    private static readonly Brush Blank = Ink(0, 0, 0, 0);
    private static readonly Brush Selected = Ink(30, 57, 56);
    private static readonly Brush[] Palette = [Mint, Sky, Lilac, OutputAccent, Coral];

    private static TextBlock Type(string value, double size = 13, Brush? color = null, bool strong = false) => new()
    {
        Text = value, Foreground = color ?? Paper, FontSize = size,
        FontFamily = new FontFamily(size >= 22 ? "Segoe UI Variable Display" : "Segoe UI Variable Text"),
        FontWeight = strong ? FontWeights.SemiBold : FontWeights.Normal,
        TextTrimming = TextTrimming.CharacterEllipsis, VerticalAlignment = VerticalAlignment.Center
    };

    private static StackPanel Stack(double gap, params FrameworkElement[] children)
    {
        var panel = new StackPanel { Spacing = gap };
        foreach (var child in children) panel.Children.Add(child);
        return panel;
    }

    private static StackPanel Across(double gap, params FrameworkElement[] children)
    {
        var panel = Stack(gap, children);
        panel.Orientation = Orientation.Horizontal;
        panel.VerticalAlignment = VerticalAlignment.Center;
        return panel;
    }

    private static Grid Split(FrameworkElement left, FrameworkElement right, double gap = 8, double? ratio = null)
    {
        var grid = new Grid { ColumnSpacing = gap };
        grid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(ratio ?? 1, GridUnitType.Star) });
        grid.ColumnDefinitions.Add(new ColumnDefinition { Width = ratio is null ? GridLength.Auto : new GridLength(1, GridUnitType.Star) });
        Grid.SetColumn(right, 1);
        grid.Children.Add(left);
        grid.Children.Add(right);
        return grid;
    }

    private FrameworkElement Columns(FrameworkElement first, FrameworkElement second, double ratio = 1) =>
        wideDashboard ? Split(first, second, 14, ratio) : Stack(12, first, second);

    private static Grid Cells(int columns, params FrameworkElement[] children)
    {
        var grid = new Grid { ColumnSpacing = 10, RowSpacing = 10 };
        foreach (var child in children) grid.Children.Add(child);
        ArrangeCards(grid, columns);
        return grid;
    }

    private Border Tile(FrameworkElement body, double padding = 17)
    {
        var border = new Border { Style = (Style)Layout.Resources["Card"], Padding = new Thickness(padding), Child = body };
        return border;
    }

    private static FontIcon SymbolIcon(string glyph, Brush color, int size = 15) =>
        new() { Glyph = glyph, Foreground = color, FontSize = size, VerticalAlignment = VerticalAlignment.Center };

    private static Button ActionButton(string name, FrameworkElement content, Action action, double inset = 0)
    {
        var button = new Button { Content = content, Padding = new Thickness(inset), Background = Blank,
            HorizontalContentAlignment = HorizontalAlignment.Stretch, HorizontalAlignment = HorizontalAlignment.Stretch,
            VerticalAlignment = VerticalAlignment.Center, BorderThickness = new Thickness(0), CornerRadius = new CornerRadius(7) };
        AutomationProperties.SetName(button, name);
        button.Click += (_, _) => action();
        return button;
    }

    private static FrameworkElement Hint(FrameworkElement element, string text)
    {
        ToolTipService.SetToolTip(element, text);
        AutomationProperties.SetName(element, text);
        return element;
    }

    private static string Short(double? value) => value.HasValue ? Compact(value.Value) : "—";
    private static string Duration(double? milliseconds) => milliseconds switch
    {
        null => "—", < 1000 => $"{milliseconds:0}ms", < 60_000 => $"{milliseconds / 1000:0.#}s",
        < 3_600_000 => $"{(int)(milliseconds.Value / 60000)}m {(int)(milliseconds.Value / 1000) % 60:00}s",
        < 86_400_000 => $"{milliseconds / 3600000:0.#}h",
        _ => $"{milliseconds / 86400000:0.#}d"
    };
    private static string Countdown(TimeSpan left) => left.TotalDays >= 1 ? $"{(int)left.TotalDays}d {left.Hours}h"
        : left.TotalHours >= 1 ? $"{left.Hours}h {left.Minutes}m" : left.TotalMinutes >= 1 ? $"{left.Minutes}m" : "<1m";
    private static string Percent(double numerator, double denominator) => denominator > 0 ? $"{numerator / denominator:P0}" : "—";

    private static FrameworkElement Dial(double percent, double size, Brush accent)
    {
        // Leave a gap at the foot of the instrument, with ticks every 2%.
        var canvas = new Canvas { Width = 160, Height = 142 };
        Point Polar(double radius, double fraction)
        {
            var angle = Math.PI * (.75 + 1.5 * fraction);
            return new Point(80 + radius * Math.Cos(angle), 80 + radius * Math.Sin(angle));
        }
        void Arc(double fraction, Brush brush)
        {
            if (fraction <= 0) return;
            var path = new Polyline { Stroke = brush, StrokeThickness = 12, StrokeStartLineCap = PenLineCap.Round, StrokeEndLineCap = PenLineCap.Round };
            for (var i = 0; i <= 120; i++) path.Points.Add(Polar(61, fraction * i / 120));
            canvas.Children.Add(path);
        }
        Arc(1, Edge);
        Arc(percent / 100, accent);
        for (int i = 0; i <= 50; i++)
        {
            var from = Polar(72, i / 50d);
            var to = Polar(i % 5 == 0 ? 79 : 75, i / 50d);
            canvas.Children.Add(new Line { X1 = from.X, Y1 = from.Y, X2 = to.X, Y2 = to.Y,
                Stroke = i * 2 <= percent ? accent : QuietGrid, StrokeThickness = 1.7 });
        }
        var number = Type($"{percent:0.#}%", percent % 1 != 0 ? 24 : 32, Paper, true);
        number.Width = 110;
        number.TextAlignment = TextAlignment.Center;
        Place(canvas, number, 25, 53);
        var left = Type("left", 14, Muted);
        left.Width = 110;
        left.TextAlignment = TextAlignment.Center;
        Place(canvas, left, 25, 92);
        return new Viewbox { Child = canvas, Width = size, Height = size * 142 / 160 };
    }

    private static string WindowName(int mins) => mins switch
    {
        10080 => "Weekly", 1440 => "Daily", _ when mins % 60 == 0 => $"{mins / 60}h", _ => $"{mins}m"
    };

    private FrameworkElement Capacity(Dashboard report, bool small)
    {
        var profile = report.Account;
        var now = DateTimeOffset.UtcNow;
        var windows = profile?.Windows.Where(w => w.End > now.ToUnixTimeMilliseconds()).OrderByDescending(w => w.Used).ToArray() ?? [];
        var primary = windows.FirstOrDefault();
        var age = primary == null ? TimeSpan.Zero : now - DateTimeOffset.FromUnixTimeMilliseconds(primary.At);
        var live = profile?.Live == true && age.TotalMinutes < 3;
        var status = profile?.Blocked == true ? "Blocked" : report.AccountPending ? "Syncing" : primary == null ? "No reading"
            : live ? "Live" : age.TotalMinutes < 1 ? "Recorded" : $"{Countdown(age)} ago";
        var tagColor = profile?.Blocked == true ? Coral : live ? Mint : Muted;
        var heading = Split(Type("Codex limits", 15, Paper, true), Across(6,
            new Ellipse { Width = 6, Height = 6, Fill = tagColor }, Type(status, 12, tagColor, true)));
        var body = Stack(small ? 5 : 13, heading);
        if (primary != null)
        {
            var left = 100 - primary.Used;
            var remaining = DateTimeOffset.FromUnixTimeMilliseconds(primary.End) - now;
            var accent = left <= 10 || profile?.Blocked == true ? Coral : left <= 25 ? OutputAccent : Mint;
            var meter = Dial(left, small ? 112 : 151, accent);
            var details = Stack(4, Type(WindowName(primary.Minutes) + " reset", 12, Muted),
                Type(Countdown(remaining), small ? 22 : 25, Paper, true),
                Type(DateTimeOffset.FromUnixTimeMilliseconds(primary.End).ToLocalTime().ToString("ddd d MMM · HH:mm"), 12, Muted));
            if (remaining.TotalHours >= 1 && left > 0 && profile?.Blocked != true)
            {
                var rate = remaining.TotalDays >= 1 ? $"{left / remaining.TotalDays:0.#}% / day" : $"{left / remaining.TotalHours:0.#}% / h";
                details.Children.Add(Hint(Type($"Budget  {rate}", 12, Sky, true),
                    "Even share of the remaining allowance until reset"));
            }
            details.VerticalAlignment = VerticalAlignment.Center;
            var row = Split(details, meter, 4);
            body.Children.Add(Hint(row, $"{WindowName(primary.Minutes)} · {left:0.#}% left · {primary.Used:0.#}% used · {status}"));
            if (windows.Length > 1)
            {
                var other = windows[1];
                var reset = DateTimeOffset.FromUnixTimeMilliseconds(other.End) - now;
                body.Children.Add(Split(Type($"{WindowName(other.Minutes)}  ·  {100 - other.Used:0.#}% left", 12, Sky, true),
                    Type($"Resets in {Countdown(reset)}", 12, Muted)));
                body.Children.Add(Track(1 - other.Used / 100, Sky));
            }
            else if (!small)
            {
                var timeLeft = Math.Clamp(remaining.TotalMinutes / primary.Minutes, 0, 1);
                body.Children.Add(Split(Type("Time left", 12, Muted), Type($"{timeLeft:P0}", 12, Sky, true)));
                body.Children.Add(Track(timeLeft, Sky));
            }
        }
        else
        {
            body.Children.Add(Type("—", 31, Muted));
            body.Children.Add(Type("Refresh after using Codex", 13, Muted));
        }
        var tile = Tile(body, small ? 14 : 17);
        tile.Background = Fade(ColorHelper.FromArgb(255, 21, 33, 43), ColorHelper.FromArgb(255, 20, 27, 36), true);
        return tile;
    }

    private Canvas? tokenGraph;
    private TextBlock? tokenReadout;
    private int highlighted = -1;
    private bool showCompletions;

    private FrameworkElement TokenPanel(Dashboard report, bool small)
    {
        var total = report.Totals;
        var today = report.Daily.Length == 1;
        var scope = report.TokenUsage;
        var hourly = today && (showCompletions || scope.Scope == "local" || scope.LocalToday && total.Tokens == total.LocalTokens);
        var tokens = hourly ? report.Activity.Hours.Select(h => (long?)h.Tokens).ToArray() : report.Daily.Select(d => d.Tokens).ToArray();
        var tasks = today ? report.Activity.Hours.Select(h => h.Completed).ToArray() : report.Daily.Select(d => d.Completed).ToArray();
        var values = showCompletions ? tasks.Select(t => (long?)t).ToArray() : tokens;
        var count = hourly ? report.Activity.CurrentHour + 1 : values.Length;
        var peak = Math.Max(1, values.Max() ?? 0);
        var chart = tokenGraph = new Canvas { Height = small ? 64 : 116, Background = Blank };
        var label = tokenReadout = Type("", 12, Mint, true);
        var amount = Type(Short(showCompletions ? report.Completed : total.Tokens), small ? 30 : 40, Paper, true);
        Hint(amount, showCompletions ? $"{report.Completed:N0} completed tasks"
            : total.Tokens is long n ? $"{n:N0} tokens · {scope.Label}" : scope.Label);
        var mode = Across(2);
        foreach (var work in new[] { false, true })
        {
            var on = work == showCompletions;
            var button = ActionButton(work ? "Chart tasks" : "Chart tokens", Type(work ? "Tasks" : "Tokens", 12, on ? Mint : Muted, true), () =>
            {
                if (work == showCompletions) return;
                showCompletions = work;
                RenderHome(report);
            });
            button.Padding = new Thickness(9, 4, 9, 4);
            if (on) button.Background = Ink(35, 65, 65);
            mode.Children.Add(button);
        }
        var info = small ? Split(Across(8, amount, Type("tokens", 13, Muted)), label) :
            Split(Stack(0, Type(showCompletions ? "Tasks done" : "Tokens used", 15, Muted, true), amount), Stack(8, mode, label));
        var body = Stack(small ? 4 : 9, info);
        if (!showCompletions) body.Children.Add(Type(scope.Label, 12, scope.LocalToday ? OutputAccent : Sky, true));
        // The account reports daily values only. Do not plot an unrelated
        // workstation curve under an all-device total.
        if (today && !hourly)
        {
            tokenGraph = null;
            label.Text = ShortDate(report.Dates[^1]);
            if (report.Account is { Lifetime: not null } account)
                body.Children.Add(Cells(2, NumberPair("Account peak day", Short(account.Peak)),
                    NumberPair("Lifetime", Short(account.Lifetime), Mint)));
            else if (!report.AccountPending) body.Children.Add(Caption("No account reading for today."));
            return Tile(body, small ? 13 : 17);
        }
        var highlight = new Line { Stroke = Mint, StrokeThickness = 1, Y1 = 2, Y2 = chart.Height - 21, Opacity = .65, IsHitTestVisible = false };
        var marker = new Ellipse { Width = 9, Height = 9, Stroke = Paper, StrokeThickness = 2, Fill = Mint, IsHitTestVisible = false };
        highlighted = -1;
        string Key(int index) => today ? $"{index:00}:00" : ShortDate(report.Daily[index].Date!);
        double X(int index) => 12 + (chart.ActualWidth - 24) * index / (values.Length - 1);
        double Y(int index) => 6 + (chart.Height - 27) * (1 - (double)values[index]!.Value / peak);
        void Inspect(int i)
        {
            highlighted = Math.Clamp(i, 0, count - 1);
            var x = X(highlighted);
            highlight.X1 = highlight.X2 = x;
            Canvas.SetLeft(marker, x - 4.5);
            marker.Visibility = values[highlighted].HasValue ? Visibility.Visible : Visibility.Collapsed;
            if (values[highlighted].HasValue) Canvas.SetTop(marker, Y(highlighted) - 4.5);
            label.Text = $"{Key(highlighted)}   {Short(values[highlighted])}" + (showCompletions ? " done" : "");
            var detail = hourly ? $"{tokens[highlighted]:N0} local tokens" : DayTokens(report.Daily[highlighted]);
            Hint(label, $"{Key(highlighted)} · {detail} · {tasks[highlighted]} tasks");
        }
        chart.SizeChanged += (_, _) =>
        {
            if (chart.ActualWidth < 80) return;
            chart.Children.Clear();
            for (int i = 0; i <= 2; i++)
            {
                double y = 6 + (chart.Height - 27) * i / 2;
                chart.Children.Add(new Line { X1 = 0, X2 = chart.ActualWidth, Y1 = y, Y2 = y,
                    Stroke = QuietGrid, StrokeDashArray = new DoubleCollection { 3, 4 }, StrokeThickness = 1 });
            }
            // Split at missing dates. A reported zero still lies on the baseline.
            for (int i = 0; i < count;)
            {
                if (!values[i].HasValue) { i++; continue; }
                var start = i;
                var fill = new Polygon { Fill = Fade(ColorHelper.FromArgb(99, 63, 222, 170), ColorHelper.FromArgb(0, 50, 188, 161)) };
                var line = new Polyline { Stroke = Mint, StrokeThickness = 2.5, StrokeLineJoin = PenLineJoin.Round };
                fill.Points.Add(new Point(X(i), chart.Height - 21));
                while (i < count && values[i].HasValue)
                {
                    var point = new Point(X(i), Y(i));
                    fill.Points.Add(point);
                    line.Points.Add(point);
                    i++;
                }
                if (i == start + 1)
                {
                    Place(chart, new Ellipse { Width = 6, Height = 6, Fill = Mint }, X(start) - 3, Y(start) - 3);
                    continue;
                }
                fill.Points.Add(new Point(X(i - 1), chart.Height - 21));
                chart.Children.Add(fill);
                chart.Children.Add(line);
            }
            var ticks = today ? new[] { 0, 6, 12, 18, 23 } : Enumerable.Range(0, 7)
                .Select(i => (int)Math.Round((values.Length - 1) * i / 6d)).ToArray();
            foreach (var i in ticks)
            {
                var text = Type(today ? $"{i:00}h" : values.Length > 7 ? ShortDate(report.Daily[i].Date!) : report.Daily[i].Date![8..], 11, Muted);
                text.Width = 46;
                text.TextAlignment = TextAlignment.Center;
                Place(chart, text, Math.Clamp(X(i) - 23, 0, chart.ActualWidth - 46), chart.Height - 16);
            }
            chart.Children.Add(highlight);
            chart.Children.Add(marker);
            Inspect(highlighted < 0 ? count - 1 : highlighted);
        };
        void Read(double x) => Inspect((int)Math.Round((x - 12) * (values.Length - 1) / Math.Max(1, chart.ActualWidth - 24)));
        chart.PointerMoved += (_, e) => Read(e.GetCurrentPoint(chart).Position.X);
        chart.PointerPressed += (_, e) => Read(e.GetCurrentPoint(chart).Position.X);
        var focus = new ContentControl { Content = chart, HorizontalContentAlignment = HorizontalAlignment.Stretch, IsTabStop = true };
        AutomationProperties.SetName(focus, (showCompletions ? "Tasks done" : "Tokens used") + ". Left and right arrows to inspect activity.");
        AutomationProperties.SetLiveSetting(label, Microsoft.UI.Xaml.Automation.Peers.AutomationLiveSetting.Polite);
        focus.KeyDown += (_, args) =>
        {
            if (args.Key is not (VirtualKey.Left or VirtualKey.Right)) return;
            Inspect(highlighted + (args.Key == VirtualKey.Left ? -1 : 1));
            args.Handled = true;
        };
        body.Children.Add(focus);
        if (showCompletions)
        {
            var active = values.Count(v => v > 0);
            var unit = today ? "h" : "d";
            body.Children.Add(Split(Type($"{active}{unit} with completions", 12, Muted),
                Type($"Peak  {Short(values.Max())} / {unit}", 12, Sky, true)));
        }
        else if (!small && scope.Scope == "local")
        {
            var inputs = Type($"{Compact(total.Input)} input   ·   {Short(total.Output)} output", 12, Muted);
            var cached = Type($"{Percent(total.Cached, total.Input)} cached", 12, Sky, true);
            body.Children.Add(Split(inputs, cached));
        }
        var tile = Tile(body, small ? 13 : 17);
        tile.Background = Fade(ColorHelper.FromArgb(255, 19, 43, 44), ColorHelper.FromArgb(255, 18, 30, 38), true);
        return tile;
    }
}
