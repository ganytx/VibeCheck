using System;
using System.Runtime.InteropServices;
using System.Windows.Forms;

namespace VibeCheck.Desktop
{
    internal static class Program
    {
        [DllImport("user32.dll")]
        private static extern bool SetProcessDPIAware();

        [STAThread]
        private static void Main()
        {
            try
            {
                SetProcessDPIAware();
            }
            catch
            {
                // ignore
            }

            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);

            using var backend = new BackendHost();
            try
            {
                backend.EnsureRunning();
            }
            catch (Exception ex)
            {
                MessageBox.Show(
                    ex.Message,
                    "VibeCheck 启动失败",
                    MessageBoxButtons.OK,
                    MessageBoxIcon.Error);
                return;
            }

            Application.Run(new MainForm(backend));
        }
    }
}
