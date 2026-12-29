using System.Net.Http;
using System.Text.Json;

namespace OpenToken;

// Public release metadata only. Never accept a download or navigation URL from the response.
internal sealed class ReleaseUpdates(string directory)
{
    private const string Repository = "Shudufhadzo/OpenToken";
    private const string Endpoint = $"https://api.github.com/repos/{Repository}/releases/latest";
    private readonly string marker = Path.Combine(directory, "notified-version");
    private Version? notified;

    internal static bool Enabled()
    {
        try { return Microsoft.Win32.Registry.GetValue(@"HKEY_CURRENT_USER\Software\OpenToken", "CheckForUpdates", 1) is not 0; }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException or System.Security.SecurityException)
        {
            return false;
        }
    }

    internal static Uri ReleasePage(Version version) =>
        new($"https://github.com/{Repository}/releases/tag/v{version}");

    private sealed record Release(string? TagName, bool? Draft, bool? Prerelease, Asset?[]? Assets);
    private sealed record Asset(string? Name, string? State, long Size);
    private static readonly JsonSerializerOptions Json = new() { PropertyNamingPolicy = JsonNamingPolicy.SnakeCaseLower };

    internal static Version? FindUpdate(string json, Version installed)
    {
        var release = JsonSerializer.Deserialize<Release>(json, Json);
        if (release is not { Draft: false, Prerelease: false, TagName: { Length: > 1 } tag, Assets: { } assets }
            || !Version.TryParse(tag.AsSpan(1), out var version)
            || version.Build < 0 || version.Revision >= 0 || tag != $"v{version}" || version <= installed)
            return null;
        return assets.Any(asset => asset is { State: "uploaded", Size: > 0 }
            && asset.Name == $"OpenToken-Setup-{version}-x64.exe") ? version : null;
    }

    internal void NotifyOnce(Version version, Func<Version, bool> send)
    {
        if (notified is null)
        {
            try { Version.TryParse(File.ReadAllText(marker), out notified); }
            catch (Exception error) when (error is IOException or UnauthorizedAccessException) { }
        }
        if (version <= notified || !send(version)) return;
        notified = version;
        try
        {
            Directory.CreateDirectory(directory);
            File.WriteAllText(marker, version.ToString());
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException)
        {
            // Keep deduplicating in memory if this profile cannot persist the version.
        }
    }

    internal async Task WatchAsync(Action<Version?> present, Func<Version, bool> send, CancellationToken stop)
    {
        var installed = typeof(App).Assembly.GetName().Version!;
        using var client = new HttpClient(new HttpClientHandler { AllowAutoRedirect = false, UseCookies = false })
        {
            Timeout = TimeSpan.FromSeconds(15),
            MaxResponseContentBufferSize = 512 * 1024,
        };
        client.DefaultRequestHeaders.UserAgent.ParseAdd("OpenToken-Desktop");
        client.DefaultRequestHeaders.Accept.ParseAdd("application/vnd.github+json");
        using var timer = new PeriodicTimer(TimeSpan.FromHours(12));
        try
        {
            do
            {
                try
                {
                    var release = FindUpdate(await client.GetStringAsync(Endpoint, stop), installed);
                    if (stop.IsCancellationRequested) return;
                    present(release);
                    if (release is not null) NotifyOnce(release, send);
                }
                catch (HttpRequestException error) when (error.StatusCode == System.Net.HttpStatusCode.NotFound)
                {
                    if (!stop.IsCancellationRequested) present(null);
                }
                catch (Exception error) when (error is HttpRequestException or TaskCanceledException or JsonException)
                {
                    // Keep the last known banner while offline or rate limited.
                }
            } while (await timer.WaitForNextTickAsync(stop));
        }
        catch (OperationCanceledException) when (stop.IsCancellationRequested) { }
    }
}
