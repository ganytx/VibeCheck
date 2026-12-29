using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Runtime.InteropServices;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

namespace VibeCheck.Desktop
{
    internal sealed class MainForm : Form
    {
        private const int DwmwaUseImmersiveDarkMode = 20;
        private const int DwmwaCaptionColor = 35;
        private const int DwmwaTextColor = 36;

        [DllImport("dwmapi.dll")]
        private static extern int DwmSetWindowAttribute(IntPtr hwnd, int attr, ref int attrValue, int attrSize);

        private readonly BackendHost _backend;
        private readonly WebView2 _webView;
        private readonly JavaScriptSerializer _json = new JavaScriptSerializer();

        public MainForm(BackendHost backend)
        {
            _backend = backend;

            Text = "VibeCheck";
            Width = 1460;
            Height = 920;
            MinimumSize = new Size(1120, 700);
            StartPosition = FormStartPosition.CenterScreen;
            BackColor = Color.FromArgb(7, 8, 10);

            _webView = new WebView2
            {
                Dock = DockStyle.Fill,
                DefaultBackgroundColor = Color.FromArgb(7, 8, 10),
            };
            Controls.Add(_webView);

            Load += OnFormLoad;
            FormClosing += OnFormClosing;
        }

        protected override void OnHandleCreated(EventArgs e)
        {
            base.OnHandleCreated(e);
            ApplyDarkTitleBar();
        }

        private void ApplyDarkTitleBar()
        {
            try
            {
                int useDark = 1;
                DwmSetWindowAttribute(Handle, DwmwaUseImmersiveDarkMode, ref useDark, sizeof(int));

                // COLORREF format is 0x00BBGGRR -> #111216 = (R:0x11, G:0x12, B:0x16)
                int captionColor = (0x16 << 16) | (0x12 << 8) | 0x11;
                DwmSetWindowAttribute(Handle, DwmwaCaptionColor, ref captionColor, sizeof(int));

                // #e6e8ec
                int textColor = (0xEC << 16) | (0xE8 << 8) | 0xE6;
                DwmSetWindowAttribute(Handle, DwmwaTextColor, ref textColor, sizeof(int));
            }
            catch
            {
                // Older Windows 10 builds ignore caption color attributes safely
            }
        }

        private async void OnFormLoad(object sender, EventArgs e)
        {
            try
            {
                string userDataDir = Path.Combine(
                    Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                    "VibeCheck",
                    "WebView2");
                Directory.CreateDirectory(userDataDir);

                CoreWebView2Environment env = await CoreWebView2Environment.CreateAsync(null, userDataDir);
                await _webView.EnsureCoreWebView2Async(env);

                CoreWebView2 core = _webView.CoreWebView2;
                core.Settings.IsStatusBarEnabled = false;
                core.Settings.AreDefaultContextMenusEnabled = true;

                // Expose the same desktop bridge contract expected by the React frontend
                const string bridgeScript = @"
(() => {
  const pending = new Map();
  let seq = 0;
  window.__vcResolveBridge = (id, value) => {
    const fn = pending.get(id);
    if (fn) { pending.delete(id); fn(value); }
  };
  window.vibecheckDesktop = {
    isDesktop: true,
    platform: 'win32',
    shell: 'webview2',
    hasTitleBarOverlay: false,
    selectFolder: () => new Promise((resolve) => {
      const id = 'fp_' + (++seq);
      pending.set(id, resolve);
      window.chrome.webview.postMessage({ type: 'selectFolder', id });
    }),
  };
})();";
                await core.AddScriptToExecuteOnDocumentCreatedAsync(bridgeScript);

                core.WebMessageReceived += OnWebMessageReceived;
                core.NewWindowRequested += OnNewWindowRequested;

                string devUrl = Environment.GetEnvironmentVariable("VIBECHECK_DEV_URL");
                core.Navigate(string.IsNullOrWhiteSpace(devUrl) ? _backend.BaseUrl : devUrl.Trim());
            }
            catch (WebView2RuntimeNotFoundException)
            {
                MessageBox.Show(
                    "未检测到 Microsoft Edge WebView2 运行时，请前往 Microsoft 官网安装 WebView2 Runtime。",
                    "VibeCheck",
                    MessageBoxButtons.OK,
                    MessageBoxIcon.Error);
                Close();
            }
            catch (Exception ex)
            {
                MessageBox.Show(
                    $"VibeCheck 界面初始化失败：{ex.Message}",
                    "VibeCheck",
                    MessageBoxButtons.OK,
                    MessageBoxIcon.Error);
                Close();
            }
        }

        private async void OnWebMessageReceived(object sender, CoreWebView2WebMessageReceivedEventArgs e)
        {
            try
            {
                var msg = _json.Deserialize<Dictionary<string, object>>(e.WebMessageAsJson);
                if (msg == null || !msg.TryGetValue("type", out object typeObj)) return;

                if (string.Equals(typeObj as string, "selectFolder", StringComparison.Ordinal))
                {
                    string reqId = msg.TryGetValue("id", out object idObj) ? idObj as string : string.Empty;
                    string picked = FolderPicker.PickFolder(Handle, "选择要审查的本地 Git 代码仓库");
                    string idJson = _json.Serialize(reqId);
                    string valJson = picked == null ? "null" : _json.Serialize(picked);
                    await _webView.CoreWebView2.ExecuteScriptAsync(
                        $"window.__vcResolveBridge && window.__vcResolveBridge({idJson}, {valJson});");
                }
            }
            catch
            {
                // ignore malformed bridge message
            }
        }

        private void OnNewWindowRequested(object sender, CoreWebView2NewWindowRequestedEventArgs e)
        {
            if (Uri.TryCreate(e.Uri, UriKind.Absolute, out Uri uri) &&
                (uri.Scheme == Uri.UriSchemeHttp || uri.Scheme == Uri.UriSchemeHttps))
            {
                e.Handled = true;
                try
                {
                    Process.Start(new ProcessStartInfo(uri.AbsoluteUri) { UseShellExecute = true });
                }
                catch
                {
                    // ignore
                }
            }
        }

        private void OnFormClosing(object sender, FormClosingEventArgs e)
        {
            try
            {
                _backend.Dispose();
            }
            catch
            {
                // ignore
            }
        }
    }
}
