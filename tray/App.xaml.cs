using Microsoft.UI.Xaml;
using System.Runtime.InteropServices;

namespace OpenToken;

public sealed partial class App : Application
{
    private readonly Collector collector = new();
    private MainWindow? trayWindow;
    private MainWindow? dashboardWindow;
    private Mutex? instance;
    private EventWaitHandle? activate;
    private RegisteredWaitHandle? activation;
    private readonly CancellationTokenSource stopUpdates = new();
    private Version? availableUpdate;
    private bool closing;

    public App() => InitializeComponent();

    protected override void OnLaunched(LaunchActivatedEventArgs args)
    {
        var arguments = Environment.GetCommandLineArgs();
        var checkIndex = Array.IndexOf(arguments, "--verify");
        if (checkIndex >= 0 && checkIndex + 2 < arguments.Length)
        {
            trayWindow = new MainWindow(this, collector, compact: true, verifying: true);
            _ = trayWindow.VerifyAsync(arguments[checkIndex + 1], arguments[checkIndex + 2]);
            return;
        }

        var userScope = System.Security.Principal.WindowsIdentity.GetCurrent().User?.Value ?? Environment.UserName;
        var scope = $"Local\\OpenToken.{userScope}";
        var background = arguments.Contains("--background");
        var activationWindowTitle = $"{scope}.Tray";
        activate = new EventWaitHandle(false, EventResetMode.AutoReset, scope + ".Show");
        instance = new Mutex(true, scope, out var firstInstance);
        if (!firstInstance)
        {
            if (!background)
            {
                var target = FindWindow(null, activationWindowTitle);
                if (target != 0 && GetWindowThreadProcessId(target, out var processId) != 0)
                    AllowSetForegroundWindow(processId);
                activate.Set();
            }
            Close();
            return;
        }

        var window = new MainWindow(this, collector, compact: true) { Title = activationWindowTitle };
        trayWindow = window;
        activation = ThreadPool.RegisterWaitForSingleObject(activate, (_, _) =>
        {
            window.DispatcherQueue.TryEnqueue(() => OpenDashboard());
        }, null, Timeout.Infinite, false);
        if (!background) OpenDashboard();
        if (ReleaseUpdates.Enabled())
        {
            var updates = new ReleaseUpdates(Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "OpenToken"));
            _ = updates.WatchAsync(PresentUpdate, window.NotifyUpdate, stopUpdates.Token);
        }
    }

    internal void PresentUpdate(Version? version)
    {
        availableUpdate = version;
        trayWindow?.SetUpdateBanner(version);
        dashboardWindow?.SetUpdateBanner(version);
    }

    internal MainWindow? OpenDashboard(bool verifying = false)
    {
        if (closing) return null;
        trayWindow?.HidePanel();
        if (dashboardWindow is null)
        {
            var dashboard = new MainWindow(this, collector, compact: false, verifying: verifying);
            dashboard.SetUpdateBanner(availableUpdate);
            dashboard.Closed += (_, _) => dashboardWindow = null;
            dashboardWindow = dashboard;
        }
        dashboardWindow.ShowDashboard();
        return dashboardWindow;
    }

    internal void InvalidateOtherWindow(MainWindow from)
    {
        var other = from == trayWindow ? dashboardWindow : trayWindow;
        other?.InvalidateData();
    }

    internal void UpdateTrayTip(AccountReport? account) => trayWindow?.UpdateTip(account);

    internal void Close()
    {
        if (closing) return;
        closing = true;
        stopUpdates.Cancel();
        stopUpdates.Dispose();
        activation?.Unregister(null);
        activate?.Dispose();
        instance?.Dispose();
        trayWindow?.Shutdown();
        dashboardWindow?.Shutdown();
        collector.Dispose();
        Exit();
    }

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern nint FindWindow(string? className, string title);
    [DllImport("user32.dll")]
    private static extern uint GetWindowThreadProcessId(nint window, out uint processId);
    [DllImport("user32.dll")]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool AllowSetForegroundWindow(uint processId);
}
