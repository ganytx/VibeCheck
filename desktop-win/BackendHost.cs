using System;
using System.Diagnostics;
using System.IO;
using System.Net;
using System.Threading;
using Microsoft.Win32;

namespace VibeCheck.Desktop
{
    internal sealed class BackendHost : IDisposable
    {
        private Process _process;
        public int Port { get; }
        public string BaseUrl => $"http://127.0.0.1:{Port}";

        public BackendHost()
        {
            string envPort = Environment.GetEnvironmentVariable("VIBECHECK_PORT");
            Port = int.TryParse(envPort, out int parsed) && parsed > 0 ? parsed : 3456;
        }

        public void EnsureRunning()
        {
            if (IsHealthy())
            {
                return;
            }

            string exeDir = AppDomain.CurrentDomain.BaseDirectory.TrimEnd(Path.DirectorySeparatorChar);
            ResolvePaths(exeDir, out string serverEntry, out string distDir, out string resourcesDir, out string dataDir, out string workDir);

            string nodeExe = FindNodeExecutable(exeDir);
            if (string.IsNullOrEmpty(nodeExe))
            {
                throw new InvalidOperationException(
                    "未找到 Node.js 运行环境。\n\n" +
                    "• 精简版（lite）需要系统安装 Node.js 18+（https://nodejs.org/）\n" +
                    "• 或者请下载免安装依赖的独立版（standalone）");
            }

            Directory.CreateDirectory(dataDir);

            var psi = new ProcessStartInfo
            {
                FileName = nodeExe,
                Arguments = $"\"{serverEntry}\"",
                WorkingDirectory = workDir,
                UseShellExecute = false,
                CreateNoWindow = true,
                RedirectStandardOutput = true,
                RedirectStandardError = true,
            };

            psi.EnvironmentVariables["PORT"] = Port.ToString();
            psi.EnvironmentVariables["NODE_USE_ENV_PROXY"] = "1";
            psi.EnvironmentVariables["VIBECHECK_DIST_DIR"] = distDir;
            psi.EnvironmentVariables["VIBECHECK_RESOURCES_DIR"] = resourcesDir;
            psi.EnvironmentVariables["VIBECHECK_DATA_DIR"] = dataDir;

            string sysProxy = DetectWindowsProxy();
            if (!string.IsNullOrEmpty(sysProxy))
            {
                if (string.IsNullOrEmpty(psi.EnvironmentVariables["HTTPS_PROXY"]))
                {
                    psi.EnvironmentVariables["HTTPS_PROXY"] = sysProxy;
                }
                if (string.IsNullOrEmpty(psi.EnvironmentVariables["HTTP_PROXY"]))
                {
                    psi.EnvironmentVariables["HTTP_PROXY"] = sysProxy;
                }
            }

            _process = new Process { StartInfo = psi, EnableRaisingEvents = true };
            _process.OutputDataReceived += (_, __) => { };
            _process.ErrorDataReceived += (_, __) => { };

            if (!_process.Start())
            {
                throw new InvalidOperationException("无法启动 VibeCheck 本地后端服务。");
            }

            _process.BeginOutputReadLine();
            _process.BeginErrorReadLine();

            for (int i = 0; i < 60; i++)
            {
                if (IsHealthy())
                {
                    return;
                }
                if (_process.HasExited)
                {
                    throw new InvalidOperationException($"VibeCheck 本地分析引擎启动失败（退出码 {_process.ExitCode}）。");
                }
                Thread.Sleep(250);
            }

            throw new TimeoutException("VibeCheck 本地分析引擎启动超时。");
        }

        private bool IsHealthy()
        {
            try
            {
                var req = (HttpWebRequest)WebRequest.Create($"{BaseUrl}/api/health");
                req.Method = "GET";
                req.Timeout = 1000;
                req.ReadWriteTimeout = 1000;
                using var resp = (HttpWebResponse)req.GetResponse();
                return resp.StatusCode == HttpStatusCode.OK;
            }
            catch
            {
                return false;
            }
        }

        private static void ResolvePaths(
            string exeDir,
            out string serverEntry,
            out string distDir,
            out string resourcesDir,
            out string dataDir,
            out string workDir)
        {
            // Packaged layout: <ExeDir>\resources\dist-server\index.cjs
            string packagedResources = Path.Combine(exeDir, "resources");
            string packagedServer = Path.Combine(packagedResources, "dist-server", "index.cjs");
            if (File.Exists(packagedServer))
            {
                serverEntry = packagedServer;
                distDir = Path.Combine(packagedResources, "dist");
                resourcesDir = packagedResources;
                dataDir = Path.Combine(
                    Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData),
                    "VibeCheck",
                    "data");
                workDir = exeDir;
                return;
            }

            // Development layout: walk upward to locate dist-server\index.cjs
            var dir = new DirectoryInfo(exeDir);
            while (dir != null)
            {
                string devServer = Path.Combine(dir.FullName, "dist-server", "index.cjs");
                if (File.Exists(devServer))
                {
                    serverEntry = devServer;
                    distDir = Path.Combine(dir.FullName, "dist");
                    resourcesDir = dir.FullName;
                    dataDir = Path.Combine(dir.FullName, ".vibecheck-data");
                    workDir = dir.FullName;
                    return;
                }
                dir = dir.Parent;
            }

            throw new FileNotFoundException("未找到后端文件 dist-server/index.cjs，请先运行 npm run build:all。");
        }

        private static string FindNodeExecutable(string exeDir)
        {
            // 1. Standalone bundled node.exe
            string bundled = Path.Combine(exeDir, "runtime", "node.exe");
            if (File.Exists(bundled))
            {
                return bundled;
            }

            // 2. Search system PATH
            string pathEnv = Environment.GetEnvironmentVariable("PATH") ?? string.Empty;
            foreach (string part in pathEnv.Split(Path.PathSeparator))
            {
                string trimmed = part.Trim().Trim('"');
                if (string.IsNullOrEmpty(trimmed)) continue;
                try
                {
                    string candidate = Path.Combine(trimmed, "node.exe");
                    if (File.Exists(candidate))
                    {
                        return candidate;
                    }
                }
                catch
                {
                    // skip malformed PATH segment
                }
            }

            // 3. Common Windows install location
            string progFiles = Path.Combine(
                Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles),
                "nodejs",
                "node.exe");
            if (File.Exists(progFiles))
            {
                return progFiles;
            }

            return null;
        }

        private static string DetectWindowsProxy()
        {
            if (!string.IsNullOrEmpty(Environment.GetEnvironmentVariable("HTTPS_PROXY")) ||
                !string.IsNullOrEmpty(Environment.GetEnvironmentVariable("HTTP_PROXY")))
            {
                return null;
            }

            try
            {
                using RegistryKey key = Registry.CurrentUser.OpenSubKey(
                    @"Software\Microsoft\Windows\CurrentVersion\Internet Settings");
                if (key == null) return null;

                object enabledVal = key.GetValue("ProxyEnable");
                if (!(enabledVal is int enabled) || enabled != 1) return null;

                string raw = (key.GetValue("ProxyServer") as string ?? string.Empty).Trim();
                if (string.IsNullOrEmpty(raw) || raw.Contains("=")) return null;

                return raw.StartsWith("http", StringComparison.OrdinalIgnoreCase)
                    ? raw
                    : $"http://{raw}";
            }
            catch
            {
                return null;
            }
        }

        public void Dispose()
        {
            if (_process == null) return;
            try
            {
                if (!_process.HasExited)
                {
                    int pid = _process.Id;
                    var killer = new ProcessStartInfo
                    {
                        FileName = "taskkill.exe",
                        Arguments = $"/PID {pid} /T /F",
                        UseShellExecute = false,
                        CreateNoWindow = true,
                    };
                    using Process kp = Process.Start(killer);
                    kp?.WaitForExit(3000);
                }
            }
            catch
            {
                // ignore if already exited
            }
            finally
            {
                _process.Dispose();
                _process = null;
            }
        }
    }
}
