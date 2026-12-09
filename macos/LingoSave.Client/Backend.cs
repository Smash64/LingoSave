using System.Diagnostics;
using System.Net;
using System.Net.Sockets;
using System.Text.Json;

namespace LingoSave.Client;

internal sealed class Backend : IDisposable
{
    internal string DataRoot { get; }
    internal Uri? Address { get; private set; }
    string? launchId;
    Process? process;
    readonly HttpClient http = new(new HttpClientHandler { UseProxy = false }) { Timeout = TimeSpan.FromSeconds(2) };
    internal Backend(string? dataRoot = null)
    {
        DataRoot = dataRoot ?? Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), "Library/Application Support/LingoSave");
    }
    internal static bool IsSession(string[] parts) => parts.Length == 2 && int.TryParse(parts[0], out var port) && port is >= 1024 and <= 65535 && parts[1].Length == 32 && parts[1].All(char.IsAsciiHexDigit);
    internal static bool IsLocal(Uri uri, Uri origin) => uri.Scheme == "http" && uri.Host == "127.0.0.1" && uri.Port == origin.Port && uri.UserInfo.Length == 0;
    internal async Task StartAsync(string resources)
    {
        Directory.CreateDirectory(DataRoot);
        Environment.SetEnvironmentVariable("LINGOSAVE_DATA_DIR", DataRoot);
        Environment.SetEnvironmentVariable("PATH", "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin:" + Environment.GetEnvironmentVariable("PATH"));
        var session = Path.Combine(DataRoot, "mac-session");
        if (File.Exists(session))
        {
            var parts = File.ReadAllText(session).Split((char[]?)null, StringSplitOptions.RemoveEmptyEntries);
            if (IsSession(parts))
            {
                var address = new Uri($"http://127.0.0.1:{parts[0]}/");
                if (await Healthy(address, parts[1])) { Address = address; launchId = parts[1]; return; }
            }
        }
        foreach (var tool in new[] { "pwsh", "yt-dlp", "ffmpeg", "ffprobe" })
            if (!FindTool(tool).Any()) throw new InvalidOperationException($"缺少运行依赖 {tool}。请按安装说明安装后重新打开。");
        using (var version = Process.Start(new ProcessStartInfo(FindTool("pwsh").First())
        {
            UseShellExecute=false, ArgumentList={"-NoProfile", "-NonInteractive", "-Command", "if ($PSVersionTable.PSVersion -lt [version]'7.6') { exit 1 }"}
        }))
        {
            if (version == null) throw new InvalidOperationException("无法启动 PowerShell。");
            await version.WaitForExitAsync();
            if (version.ExitCode != 0) throw new InvalidOperationException("需要 PowerShell 7.6 或更新版本。");
        }
        int port = 0;
        for (int candidate=8765; candidate<=8772; candidate++)
        {
            try { var listener = new TcpListener(IPAddress.Loopback,candidate); listener.Start(); listener.Stop(); port=candidate; break; }
            catch (SocketException) { }
        }
        if (port == 0) throw new InvalidOperationException("本机服务端口暂不可用。");
        launchId = Guid.NewGuid().ToString("N");
        Address = new Uri($"http://127.0.0.1:{port}/");
        var start = new ProcessStartInfo(FindTool("pwsh").First())
        {
            UseShellExecute=false, RedirectStandardOutput=true, RedirectStandardError=true,
            WorkingDirectory=resources
        };
        foreach (var arg in new[] { "-NoProfile", "-NonInteractive", "-File", Path.Combine(resources,"run.ps1"), "-Port", port.ToString(), "-ParentPid", Environment.ProcessId.ToString(), "-LaunchId", launchId }) start.ArgumentList.Add(arg);
        var log = Path.Combine(DataRoot,"startup.log");
        var logGate = new object();
        void WriteLog(object sender, DataReceivedEventArgs e) { if(e.Data != null) lock(logGate) File.AppendAllText(log,e.Data+Environment.NewLine); }
        process = Process.Start(start) ?? throw new InvalidOperationException("无法启动下载服务。");
        process.OutputDataReceived += WriteLog; process.ErrorDataReceived += WriteLog;
        process.BeginOutputReadLine(); process.BeginErrorReadLine();
        for(int i=0; i<150; i++)
        {
            if (await Healthy(Address,launchId)) { File.WriteAllText(session,$"{port} {launchId}\n"); return; }
            if (process.HasExited) break;
            await Task.Delay(200);
        }
        throw new InvalidOperationException($"下载服务未能启动。诊断记录位于：{log}");
    }
    static IEnumerable<string> FindTool(string tool) => (Environment.GetEnvironmentVariable("PATH") ?? "").Split(Path.PathSeparator).Select(p=>Path.Combine(p,tool)).Where(File.Exists);
    async Task<bool> Healthy(Uri address,string id)
    {
        try { using var doc=JsonDocument.Parse(await http.GetStringAsync(new Uri(address,"api/health"))); return doc.RootElement.GetProperty("launchId").GetString()==id; }
        catch { return false; }
    }
    internal bool HasTasks()
    {
        try
        {
            using var doc=JsonDocument.Parse(http.GetStringAsync(new Uri(Address!,"api/tray")).GetAwaiter().GetResult());
            return doc.RootElement.GetProperty("activeCount").GetInt32()>0 || doc.RootElement.GetProperty("queuedCount").GetInt32()>0;
        }
        catch { return true; }
    }
    public void Dispose()
    {
        try { if(Address != null && launchId != null && Healthy(Address,launchId).GetAwaiter().GetResult()) File.WriteAllText(Path.Combine(DataRoot,"shutdown.request"),""); }
        finally { process?.Dispose(); http.Dispose(); }
    }
}
