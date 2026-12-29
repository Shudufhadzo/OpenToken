using System.Diagnostics;
using System.Text.Json;

namespace OpenToken;

internal sealed class Collector : IDisposable
{
    private readonly string? dataDirectory;
    private readonly SemaphoreSlim gate = new(1, 1);
    private readonly System.Threading.Timer idle;
    private readonly JsonSerializerOptions options = new(JsonSerializerDefaults.Web);
    private Process? worker;
    private int sequence;
    private bool disposed;

    public Collector(string? dataDirectory = null)
    {
        this.dataDirectory = dataDirectory;
        idle = new System.Threading.Timer(_ =>
        {
            // A hidden tray should not retain a large historical index.
            // Never interrupt a request. The next read reuses the disk index.
            if (!gate.Wait(0)) return;
            try { if (!disposed) ResetWorker(); }
            finally { gate.Release(); }
        });
    }

    public async Task<T> Request<T>(string action, object input)
    {
        await gate.WaitAsync().ConfigureAwait(false);
        try
        {
            ObjectDisposedException.ThrowIf(disposed, this);
            idle.Change(Timeout.Infinite, Timeout.Infinite);
            if (worker is null || worker.HasExited)
            {
                ResetWorker();
                worker = StartWorker();
            }
            using var timeout = new CancellationTokenSource(TimeSpan.FromMinutes(3));
            var id = ++sequence;
            var request = JsonSerializer.Serialize(new { id, action, input }, options);
            await worker.StandardInput.WriteLineAsync(request.AsMemory(), timeout.Token).ConfigureAwait(false);
            var line = await worker.StandardOutput.ReadLineAsync(timeout.Token).ConfigureAwait(false);
            if (line is null) throw new IOException("The local OpenToken collector closed unexpectedly. Try Refresh.");
            var reply = JsonSerializer.Deserialize<Reply<T>>(line, options);
            if (reply?.Id != id) throw new IOException("The local OpenToken collector returned an invalid response.");
            if (reply.Error is not null) throw new InvalidOperationException(reply.Error);
            return reply.Result ?? throw new IOException("The local collector did not return data.");
        }
        catch (OperationCanceledException)
        {
            ResetWorker();
            throw new TimeoutException("The sources took too long to respond. Try Refresh.");
        }
        catch (IOException)
        {
            ResetWorker();
            throw;
        }
        finally
        {
            if (!disposed) idle.Change(120_000, Timeout.Infinite);
            gate.Release();
        }
    }

    private Process StartWorker()
    {
        var node = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "nodejs", "node.exe");
        var bundled = Path.Combine(AppContext.BaseDirectory, "node.exe");
        var binary = File.Exists(bundled) ? bundled : File.Exists(node) ? node : "node.exe";
        var start = new ProcessStartInfo(binary)
        {
            CreateNoWindow = true,
            UseShellExecute = false,
            RedirectStandardInput = true,
            RedirectStandardOutput = true,
            RedirectStandardError = true,
            StandardInputEncoding = new System.Text.UTF8Encoding(false),
            StandardOutputEncoding = new System.Text.UTF8Encoding(false),
            WorkingDirectory = AppContext.BaseDirectory,
        };
        start.ArgumentList.Add(Path.Combine(AppContext.BaseDirectory, "collector.mjs"));
        if (dataDirectory is not null) start.Environment["OPENTOKEN_HOME"] = dataDirectory;
        var process = new Process { StartInfo = start };
        process.ErrorDataReceived += (_, _) => { };
        try
        {
            if (!process.Start()) throw new IOException("Could not start the OpenToken collector.");
            process.BeginErrorReadLine();
            return process;
        }
        catch (System.ComponentModel.Win32Exception)
        {
            process.Dispose();
            throw new IOException("Install Node.js 24 LTS to read local usage.");
        }
    }

    private void ResetWorker()
    {
        if (worker is null) return;
        try
        {
            if (!worker.HasExited) worker.Kill(entireProcessTree: true);
        }
        catch (InvalidOperationException) { }
        finally { worker.Dispose(); worker = null; }
    }

    public void Dispose()
    {
        disposed = true;
        idle.Dispose();
        ResetWorker();
    }

    private sealed record Reply<T>(int Id, T? Result, string? Error);
}

internal sealed record TokenTotals(long? Tokens, long LocalTokens, long Input, long Cached, long Output, double Cost, long PricedTokens);
internal sealed record ModelUsage(string Label, long Tokens, double Cost, long PricedTokens);
internal sealed record TaskBand(string Label, int Count, long Tokens, double TokenShare);
internal sealed record TaskSizes(int Count, double? Median, double? P90, long? Max, TaskBand[] Bands);
internal sealed record Outcomes(long Useful, long Waste, long Unreviewed);
internal sealed record TokenDay(string Date, long Useful, long Waste, long Unreviewed);
internal sealed record Settings(string[] Repositories, string LocalEngineer, string Timezone, string? GithubLogin);
internal sealed record SourceStatus(string Label, string Detail);
internal sealed record EngineerRow(string Label, long Tokens, int Completed, int Merged, int Pushes, double Cost, long PricedTokens);
internal sealed record PrLink(string Id, int Number, string Title, string Repository, string? HeadRepository, string? Url, string? Status);
internal sealed record LinkedUsage(long Tokens);
internal sealed record DeliveryRow(string Id, string Title, string Repository, string Engineer, string Type, string? Status, string? Url, LinkedUsage? LinkedUsage);
internal sealed record TaskRow(string Id, string Title, string Source, string Repository, string Engineer, long Tokens, long Cached, double Cost, long PricedTokens, string Category, string Status, PrLink? Link, PrLink? Suggestion, string? LinkedPrId,
    DateTimeOffset At, long? DurationMs, int Actions, int FailedActions, int FileEdits);
internal sealed record ProjectUsage(string Id, string Label, string Repository, string Kind, long Tokens, long Cached, double Cost, long PricedTokens, int Completed, int PricedTasks, double? AverageTaskCost);
internal sealed record EngineerMergeCost(string Label, int Merged, int Priced, double? Average);
internal sealed record MergedPullRequest(int Number, string Title, string Repository, string Engineer, string? Url, long Tokens, long PricedTokens, string CostStatus, double? Cost);
internal sealed record MergeCosts(int Merged, int Priced, double? Average, EngineerMergeCost[] Engineers, MergedPullRequest[] PullRequests);
internal sealed record ProjectChoice(string Id, string Label, string Repository, string Kind);
internal sealed record DailyMetrics(string? Date, long? Tokens, long LocalTokens, string? TokenSource, long Input, long Cached, long Output, int Completed, int TasksWithUsage, int PricedTasks, int Merges, int PricedMerges, int Pushes, double? TokensPerTask, double? CostPerTask, double? CostPerMerge, double? EstimatedCost);
internal sealed record ResetProject(string Label, long Tokens);
internal sealed record ResetWindow(long Start, long End, long Scheduled, long LastSeen, double Used, string Status,
    long Tokens, int Completed, ResetProject[] Projects, bool UsedIsCurrent);
internal sealed record ResetGroup(string Key, string Label, int Minutes, long UnallocatedTokens, ResetWindow[] Windows);
internal sealed record EfficiencyModel(string Label, long Tokens, long PricedTokens, double? Rate, double? HighRate, int HighTurns, double[]? Tariff);
internal sealed record EfficiencyEngineer(string Label, long Tokens, long ComparableTokens, double Cost, double Benchmark,
    double? Rate, double? HighRate, int Completed, double? Expected, string Profile);
internal sealed record EfficiencyReport(EfficiencyModel[] Models, EfficiencyEngineer[] Engineers);
internal sealed record WorkPeriod(string Start, string End, int Completed, int Merges, int PricedTasks, double? CostPerTask);
internal sealed record Productivity(int ActiveDays, int Span, WorkPeriod Earlier, WorkPeriod Recent,
    double? MedianMergeHours, int TimedMerges, string? ReviewId, long ReviewTokens, int Pending);
internal sealed record Allowance(int Minutes, long End, double Used, long At);
internal sealed record TokenUsage(string Scope, string Label, int RemoteDays, bool LocalToday, int MissingDays);
internal sealed record AccountDay(string Date, long Tokens);
internal sealed record AccountReport(Allowance[] Windows, bool Live, bool Blocked, int? Resets, long? Lifetime, long? Peak,
    int? Streak, int? Best, long? Longest, AccountDay[] Daily);
internal sealed record WorkHour(int Hour, long Tokens, int Completed);
internal sealed record ActivityReport(WorkHour[] Hours, int CurrentHour, int Commands, int CommandFailures, int Tools,
    int ToolFailures, int FileEdits, int Compactions, long ChildTokens, long Reasoning, long SampledOutput,
    int Interrupted, long StoppedTokens, int Finished, int Timed, double? MedianMs, double? FirstMs, long? RunMs, double? TurnsPerHour);
internal sealed record OpenPull(string Repository, int Number, string Url, string Title, string Status, DateTimeOffset? UpdatedAt);
internal sealed record Contributions(int Commits, int Issues, int Reviews, int Pulls);
internal sealed record GitReport(int Open, int Attention, int Opened, int? Files, int? Commits, long? Additions, long? Deletions,
    int Checked, int Passed, int Detailed, bool Current, bool QueuePartial, OpenPull[] Queue, Contributions? Contributions,
    int QueueChecks, int QueuePassed, int Drafts, int NeedsReview);
internal sealed record Dashboard(
    TokenTotals Totals, TokenUsage TokenUsage, Outcomes Bucket, TokenDay[] Series, double? PricedPerMillion, int Completed,
    int Merged, int PushCount, double? AverageCompletedTokens, TaskRow[] Tasks, DeliveryRow[] Delivery,
    EngineerRow[] Engineers, ProjectUsage[] Projects, MergeCosts MergeCosts, PrLink[] PullRequests, string[] Repositories, string[] SourceOptions, Settings Settings,
    SourceStatus[] SourcesStatus, string[] Dates, DateTimeOffset GeneratedAt,
    DailyMetrics[] Daily, DailyMetrics DailySummary, ProjectChoice[] ProjectOptions, ModelUsage[] Models, TaskSizes TaskSizes,
    ResetGroup[]? Resets, EfficiencyReport? Efficiency, Productivity Insights, string[] EngineerOptions, bool GithubPartial, bool GithubPending,
    ActivityReport Activity, GitReport Github, AccountReport? Account, bool AccountPending, bool GithubPushPartial, bool GithubPushUnavailable);
