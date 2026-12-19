using System.Threading.Tasks;
using System.IO;
using System.Diagnostics;
using System.Text.Json;
using System.Windows;
using Microsoft.Web.WebView2.Core;

namespace Paksap.Desktop;

public partial class MainWindow : Window
{
    private readonly string settingsPath = Path.Combine(
        Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
        "PAKSAP", "desktop-settings.json");

    private string? ongoingCall;
    private Window? reelsWindow;
    public MainWindow()
    {
        InitializeComponent();
        Loaded += MainWindow_Loaded;
    }

    private async void MainWindow_Loaded(object sender, RoutedEventArgs e)
    {
        try
        {
            await Browser.EnsureCoreWebView2Async();
            Browser.CoreWebView2.Settings.AreDefaultContextMenusEnabled = true;
            Browser.CoreWebView2.Settings.IsStatusBarEnabled = false;
            Browser.CoreWebView2.Settings.UserAgent += " PAKSAPDesktop/1";
            Browser.CoreWebView2.PermissionRequested += CoreWebView2_PermissionRequested;
            await Browser.CoreWebView2.AddScriptToExecuteOnDocumentCreatedAsync("if (window.top===window && location.origin==='https://paksap-production.up.railway.app') window.PaksapReels={open:()=>{window.chrome.webview.postMessage({type:'paksap:reels'});return true;},discover:(theme)=>{window.chrome.webview.postMessage({type:'paksap:reels-discover',theme:theme==='light'?'light':'dark'});return true;}};");
            Browser.CoreWebView2.WebMessageReceived += (_, args) =>
            {
                try
                {
                    if (!Uri.TryCreate(args.Source, UriKind.Absolute, out var source) ||
                        source.Scheme != "https" || source.Host != "paksap-production.up.railway.app" ||
                        (source.AbsolutePath != "/" && source.AbsolutePath != "/index.html")) return;
                    using var doc = JsonDocument.Parse(args.WebMessageAsJson);
                    var message = doc.RootElement;
                    var type = message.GetProperty("type").GetString();
                    if (type == "paksap:ongoing-call")
                    {
                        var id = message.GetProperty("id").GetString();
                        if (string.IsNullOrEmpty(id) || id.Length > 128) return;
                        if (message.GetProperty("active").GetBoolean()) ongoingCall = id;
                        else if (ongoingCall == id) ongoingCall = null;
                    }
                    else if (type == "paksap:reels") _ = OpenReelsAsync();
                    else if (type == "paksap:reels-discover") _ = OpenReelsAsync(true, message.TryGetProperty("theme", out var theme) && theme.GetString() == "light");
                    else if (type == "paksap:background-call" && ongoingCall != null) WindowState = WindowState.Minimized;
                }
                catch { /* Ignore other or invalid web messages. */ }
            };
            Browser.CoreWebView2.NavigationStarting += (_, _) => { ongoingCall = null; };
            Browser.CoreWebView2.NewWindowRequested += (_, args) => {
                // Google consent must occur in the user's normal, trusted browser.
                // Only explicitly clicked Drive and Google Maps links are routed here.
                if (args.IsUserInitiated && (args.Uri == "https://drive.google.com/drive/my-drive" || (Uri.TryCreate(args.Uri, UriKind.Absolute, out var mapUri) && mapUri.Scheme == "https" && mapUri.Host == "www.google.com" && mapUri.AbsolutePath.StartsWith("/maps/", StringComparison.Ordinal))))
                {
                    args.Handled = true;
                    try { Process.Start(new ProcessStartInfo(args.Uri) { UseShellExecute = true }); }
                    catch { MessageBox.Show(this, "Open this Google link in your normal browser."); }
                }
            };
            ServerAddress.Text = "https://paksap-production.up.railway.app";
            NavigateToServer(ServerAddress.Text);
            if (File.Exists(settingsPath))
            {
                using var stream = File.OpenRead(settingsPath);
                var settings = await JsonSerializer.DeserializeAsync<DesktopSettings>(stream);
                if (!string.IsNullOrWhiteSpace(settings?.ServerUrl))
                {
                    ServerAddress.Text = settings.ServerUrl;
                    NavigateToServer(settings.ServerUrl);
                }
            }
            StatusText.Text = "Secure WebView2 client ready. Camera, microphone, notifications and local storage permissions are requested when needed.";
        }
        catch (Exception ex)
        {
            StatusText.Text = $"Could not initialize the embedded browser: {ex.Message}";
        }
    }

    private async Task OpenReelsAsync(bool discovery = false, bool light = false)
    {
        if (reelsWindow != null) { reelsWindow.Activate(); return; }
        var viewer = new Microsoft.Web.WebView2.Wpf.WebView2();
        var close = new System.Windows.Controls.Button { Content = "Close Reels", Height = 40,
            Background = new System.Windows.Media.SolidColorBrush((System.Windows.Media.Color)System.Windows.Media.ColorConverter.ConvertFromString(light ? "#F0F5FB" : "#192B42")),
            Foreground = new System.Windows.Media.SolidColorBrush((System.Windows.Media.Color)System.Windows.Media.ColorConverter.ConvertFromString(light ? "#18549F" : "#89BFFF")) };
        var layout = new System.Windows.Controls.DockPanel();
        System.Windows.Controls.DockPanel.SetDock(close, System.Windows.Controls.Dock.Top);
        layout.Children.Add(close); layout.Children.Add(viewer);
        var shown = new Window { Owner = this, Title = "Reels", WindowState = WindowState.Maximized, WindowStyle = WindowStyle.None, Content = layout };
        reelsWindow = shown;
        close.Click += (_, _) => shown.Close();
        shown.Closed += (_, _) => {
            reelsWindow = null; viewer.Dispose();
            try { if (Browser.CoreWebView2 != null && Uri.TryCreate(Browser.CoreWebView2.Source, UriKind.Absolute, out var src) &&
                src.Scheme == "https" && src.Host == "paksap-production.up.railway.app")
                _ = Browser.CoreWebView2.ExecuteScriptAsync("window.dispatchEvent(new Event('paksap:reels-closed'))"); } catch {}
        };
        shown.Show();
        try
        {
            var profile = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "PAKSAP", "reels-browser");
            var environment = await CoreWebView2Environment.CreateAsync(null, profile);
            if (reelsWindow != shown) return;
            await viewer.EnsureCoreWebView2Async(environment);
            if (reelsWindow != shown) return;
            var core = viewer.CoreWebView2;
            core.Settings.IsWebMessageEnabled = false;
            core.Settings.AreHostObjectsAllowed = false;
            core.Settings.IsStatusBarEnabled = false;
            core.PermissionRequested += (_, e) => e.State = CoreWebView2PermissionState.Deny;
            core.NewWindowRequested += (_, e) => e.Handled = true;
            core.NavigationStarting += (_, e) => {
                if (!Uri.TryCreate(e.Uri, UriKind.Absolute, out var uri) || uri.Scheme != "https" || !uri.IsDefaultPort || !string.IsNullOrEmpty(uri.UserInfo))
                { e.Cancel = true; return; }
                if (discovery) { e.Cancel = !(uri.Host == "paksap-production.up.railway.app" && uri.AbsolutePath == "/youtube-player.html"); return; }
                if (uri.Host == "consent.youtube.com" || uri.Host == "consent.google.com") return;
                e.Cancel = !((uri.Host == "www.youtube.com" || uri.Host == "m.youtube.com") && (uri.AbsolutePath == "/shorts" || uri.AbsolutePath.StartsWith("/shorts/", StringComparison.Ordinal)));
            };
            if (discovery) core.Navigate("https://paksap-production.up.railway.app/youtube-player.html?theme=" + (light ? "light" : "dark"));
            else core.Navigate("https://www.youtube.com/shorts");
        }
        catch { if (reelsWindow == shown) { shown.Close(); MessageBox.Show(this, "Reels could not load. Please try again."); } }
    }

    private void Connect_Click(object sender, RoutedEventArgs e)
    {
        var value = ServerAddress.Text.Trim();
        if (!Uri.TryCreate(value, UriKind.Absolute, out var uri) ||
            (uri.Scheme != Uri.UriSchemeHttps && !(uri.IsLoopback && uri.Scheme == Uri.UriSchemeHttp)))
        {
            MessageBox.Show(this, "Enter a valid HTTPS PAKSAP server URL. HTTP is allowed only for localhost.",
                "Invalid server address", MessageBoxButton.OK, MessageBoxImage.Warning);
            return;
        }
        NavigateToServer(uri.ToString().TrimEnd('/'));
        SaveSettings(uri.ToString().TrimEnd('/'));
    }

    private void OpenBrowser_Click(object sender, RoutedEventArgs e)
    {
        Process.Start(new ProcessStartInfo("https://paksap-production.up.railway.app") { UseShellExecute = true });
    }

    private void NavigateToServer(string serverUrl)
    {
        if (Browser.CoreWebView2 is null) return;
        Browser.CoreWebView2.Navigate(serverUrl);
        StatusText.Text = $"Connected to {serverUrl}";
    }

    private void CoreWebView2_PermissionRequested(object? sender, CoreWebView2PermissionRequestedEventArgs e)
    {
        // Grant only supported requested permissions to the explicitly connected origin.
        if (!Uri.TryCreate(e.Uri, UriKind.Absolute, out var origin) ||
            !Uri.TryCreate(Browser.CoreWebView2.Source, UriKind.Absolute, out var current) ||
            !Uri.TryCreate(ServerAddress.Text.Trim(), UriKind.Absolute, out var configured) ||
            origin.GetLeftPart(UriPartial.Authority) != current.GetLeftPart(UriPartial.Authority) ||
            origin.GetLeftPart(UriPartial.Authority) != configured.GetLeftPart(UriPartial.Authority))
        { e.State = CoreWebView2PermissionState.Deny; return; }
        var purpose = e.PermissionKind switch
        {
            CoreWebView2PermissionKind.Camera => "use your camera for video calls or QR scans",
            CoreWebView2PermissionKind.Microphone => "use your microphone for calls and voice notes",
            CoreWebView2PermissionKind.Geolocation => "share your location when you explicitly enable location sharing",
            CoreWebView2PermissionKind.Notifications => "show incoming message and call notifications",
            // PersistentStorage (13) was introduced in WebView2 after some SDK releases.
            // The explicit numeric value is stable; old runtimes never emit it.
            (CoreWebView2PermissionKind)13 => "retain PAKSAP's encrypted local storage",
            _ => null
        };
        if (purpose is null)
        {
            e.State = CoreWebView2PermissionState.Deny;
            return;
        }
        var choice = MessageBox.Show(this, $"Allow PAKSAP to {purpose}?",
            "PAKSAP permission", MessageBoxButton.YesNo, MessageBoxImage.Question);
        e.State = choice == MessageBoxResult.Yes ? CoreWebView2PermissionState.Allow : CoreWebView2PermissionState.Deny;
    }

    private void SaveSettings(string serverUrl)
    {
        Directory.CreateDirectory(Path.GetDirectoryName(settingsPath)!);
        File.WriteAllText(settingsPath, JsonSerializer.Serialize(new DesktopSettings(serverUrl)));
    }

    private void Window_Closing(object? sender, System.ComponentModel.CancelEventArgs e)
    {
        if (ongoingCall != null) { e.Cancel = true; WindowState = WindowState.Minimized; return; }
        if (Uri.TryCreate(ServerAddress.Text.Trim(), UriKind.Absolute, out var uri) &&
            (uri.Scheme == Uri.UriSchemeHttps || (uri.IsLoopback && uri.Scheme == Uri.UriSchemeHttp)))
            SaveSettings(uri.ToString().TrimEnd('/'));
    }

    private sealed record DesktopSettings(string ServerUrl);
}
