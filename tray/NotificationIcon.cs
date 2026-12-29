using Windows.Graphics;
using System.Runtime.InteropServices;

namespace OpenToken;

internal sealed class NotificationIcon : IDisposable
{
    private const uint CallbackMessage = 0x8001;
    private const uint Add = 0, Modify = 1, Delete = 2, SetVersion = 4;
    private const uint LeftButtonUp = 0x0202, Select = 0x0400, KeySelect = 0x0401, ContextMenu = 0x007b;
    private const uint BalloonUserClick = 0x0405;
    private readonly nint hwnd;
    private readonly Guid identity;
    private readonly Action toggle;
    private readonly Action openRelease;
    private readonly uint explorerRestart;
    private readonly SubclassProc procedure;
    private nint icon;
    private bool registered;
    private string tip = "OpenToken";
    private long lastSelection;

    public NotificationIcon(nint hwnd, bool verifying, Action toggle, Action openRelease)
    {
        this.hwnd = hwnd;
        this.toggle = toggle;
        this.openRelease = openRelease;
        identity = verifying ? Guid.NewGuid() : new Guid("b5967516-1c3d-4788-ba60-64fbe3e0dafc");
        explorerRestart = RegisterWindowMessage("TaskbarCreated");
        icon = LoadImage(0, Path.Combine(AppContext.BaseDirectory, "OpenToken.ico"), 1, 0, 0, 0x10 | 0x40);
        if (icon == 0) throw new InvalidOperationException("The OpenToken tray icon could not be loaded.");
        procedure = WindowMessage;
        if (SetWindowSubclass(hwnd, procedure, 1, 0) == 0)
        {
            DestroyIcon(icon);
            throw new InvalidOperationException("Windows could not attach the notification-area handler.");
        }
        Register();
    }

    public bool IsRegistered => registered;
    internal void ExerciseSelection(bool keyboard = false) => SendMessage(hwnd, CallbackMessage, 0, (nint)(keyboard ? KeySelect : LeftButtonUp));

    private IconData Data() => new()
    {
        Size = (uint)Marshal.SizeOf<IconData>(), Window = hwnd, Id = 1, Flags = 0xA7,
        Callback = CallbackMessage, Icon = icon, Name = tip, Message = "", InfoTitle = "", Identity = identity,
    };

    internal void SetTip(string value)
    {
        if (tip == value || !registered) return;
        tip = value;
        var data = Data();
        ShellNotifyIcon(Modify, ref data);
    }

    internal bool NotifyUpdate(Version version)
    {
        if (!registered) return false;
        var data = Data();
        data.Flags |= 0x10; // NIF_INFO
        data.InfoFlags = 0x01 | 0x80; // NIIF_INFO | NIIF_RESPECT_QUIET_TIME
        data.InfoTitle = $"OpenToken {version} is available";
        data.Message = "View the release notes and Windows installer on GitHub.";
        return ShellNotifyIcon(Modify, ref data);
    }

    private void Register()
    {
        var data = Data();
        registered = ShellNotifyIcon(Add, ref data);
        if (registered)
        {
            data.Version = 4;
            ShellNotifyIcon(SetVersion, ref data);
        }
    }

    public RectInt32? Bounds()
    {
        var key = new IconId { Size = (uint)Marshal.SizeOf<IconId>(), Window = hwnd, Id = 1, Identity = identity };
        if (ShellGetIconRect(ref key, out var rect) != 0 || rect.Right <= rect.Left || rect.Bottom <= rect.Top) return null;
        return new RectInt32(rect.Left, rect.Top, rect.Right - rect.Left, rect.Bottom - rect.Top);
    }

    private nint WindowMessage(nint window, uint msg, nuint wParam, nint lParam, nuint subclass, nuint data)
    {
        if (msg == explorerRestart)
        {
            Register();
        }
        else if (msg == CallbackMessage)
        {
            var notification = (uint)((long)lParam & 0xffff);
            if (notification == BalloonUserClick) openRelease();
            else if (notification is LeftButtonUp or Select or KeySelect or ContextMenu)
            {
                var now = Environment.TickCount64;
                if (now - lastSelection > 150)
                {
                    lastSelection = now;
                    toggle();
                }
            }
            return 0;
        }
        return DefSubclassProc(window, msg, wParam, lParam);
    }

    public void Dispose()
    {
        var data = Data();
        if (registered) ShellNotifyIcon(Delete, ref data);
        registered = false;
        RemoveWindowSubclass(hwnd, procedure, 1);
        if (icon != 0) DestroyIcon(icon);
        icon = 0;
    }

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct IconData
    {
        public uint Size;
        public nint Window;
        public uint Id, Flags, Callback;
        public nint Icon;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 128)] public string Name;
        public uint State, StateMask;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 256)] public string Message;
        public uint Version;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 64)] public string InfoTitle;
        public uint InfoFlags;
        public Guid Identity;
        public nint BalloonIcon;
    }

    [StructLayout(LayoutKind.Sequential)] private struct IconId { public uint Size; public nint Window; public uint Id; public Guid Identity; }
    [StructLayout(LayoutKind.Sequential)] private struct Rect { public int Left, Top, Right, Bottom; }
    private delegate nint SubclassProc(nint window, uint msg, nuint wParam, nint lParam, nuint id, nuint data);

    [DllImport("shell32.dll", EntryPoint = "Shell_NotifyIconW")] [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool ShellNotifyIcon(uint message, ref IconData data);
    [DllImport("shell32.dll", EntryPoint = "Shell_NotifyIconGetRect")]
    private static extern int ShellGetIconRect(ref IconId id, out Rect rect);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern nint LoadImage(nint instance, string path, uint type, int width, int height, uint flags);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern uint RegisterWindowMessage(string name);
    [DllImport("user32.dll", EntryPoint = "SendMessageW")] private static extern nint SendMessage(nint window, uint message, nuint wParam, nint lParam);
    [DllImport("user32.dll")] private static extern int DestroyIcon(nint icon);
    [DllImport("comctl32.dll")] private static extern int SetWindowSubclass(nint window, SubclassProc procedure, nuint id, nuint data);
    [DllImport("comctl32.dll")] private static extern int RemoveWindowSubclass(nint window, SubclassProc procedure, nuint id);
    [DllImport("comctl32.dll")] private static extern nint DefSubclassProc(nint window, uint message, nuint wParam, nint lParam);
}
