// Build with the .NET Framework compiler supplied by Windows. No runtime download.
using System;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Net;
using System.Net.Sockets;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Forms;
using Microsoft.Win32;

[assembly: System.Reflection.AssemblyProduct("Crawl Foundry")]
[assembly: System.Reflection.AssemblyTitle("Crawl Foundry Setup")]

enum Step { Check, Windows, Restart, Wsl, Update, Store, Docker, Drive, Mismatch, Start, Wait, Install, Port, Existing, Installed, Stopped, StartFailed, Closed, Ready, Download, Error, Upgrade, Updated, Interrupted }
partial class Machine {
    const string Image = Preview.Image;
    const string SixthImage = "ghcr.io/crawlfoundry/crawlfoundry@sha256:cd9599bb0abfc3176921694bd862f58320f330ec3f101d215ae3091e1e34bffd";
    const string PreviousImage = "ghcr.io/crawlfoundry/crawlfoundry@sha256:1c76a60e6fe5ca6d3627638cf8c9226448e2a41d402069c32a4d2405ac2f5743";
    string Controller { get {
        if(Selected!=null && Selected.Version=="0.0.5") return PreviousImage;
        if(Selected!=null && Selected.Version=="0.0.6") return SixthImage;
        return Image;
    } }
    internal string Archive;
    const string Volume = "crawlfoundry";
    const string Engine = "--host npipe:////./pipe/dockerDesktopLinuxEngine ";
    internal const string Url = "http://127.0.0.1:3100";
    static readonly string Local = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
    static readonly string Wsl = Path.Combine(Environment.SystemDirectory, "wsl.exe");
    static readonly string Manager = Path.Combine(Local, @"Microsoft\WindowsApps\winget.exe");
    static readonly string[] Roots = {
        Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), @"Docker\Docker"),
        Path.Combine(Local, @"Programs\DockerDesktop")
    };
    string cli, desktop;
    internal string Code, SelectedDrive, Disk;
    internal volatile int Phase;
    internal int Layers;
    internal static int Marker(string line) {
        switch(line) {
        case "Starting isolated database": return 3;
        case "Installing schema": return 4;
        case "Starting services": return 5;
        default: return line.StartsWith("JavaScript rendering: ",StringComparison.Ordinal) ? 6 : 0;
        }
    }

    // Only fixed stage identifiers reach the UI. No raw logs or tickets.
    internal async Task<string> Listen(TextReader reader,bool pull) {
        var buffer=new StringBuilder();
        string line;
        while((line=await reader.ReadLineAsync().ConfigureAwait(false))!=null) {
            if(pull) {
                if(Regex.IsMatch(line,@"^[a-f0-9]{12}: (Pull complete|Already exists)$"))
                    Interlocked.Increment(ref Layers);
            } else {
                var archive=Regex.Match(line,@"/(updates/cf[a-f0-9]{16}-[0-9.]+-[a-f0-9-]{36}\.cfb)\z");
                if(archive.Success) Archive=archive.Groups[1].Value;
                int next=Marker(line);
                if(next>Phase) Phase=next;
                if(line.StartsWith("Open "+Address+" ",StringComparison.Ordinal) ||
                   Regex.IsMatch(line,@"^[a-zA-Z0-9_-]{32}$")) buffer.AppendLine(line);
            }
        }
        return buffer.ToString();
    }

    string Read(string exe, string args, int seconds) {
        var info = new ProcessStartInfo(exe, args) {
            UseShellExecute=false, CreateNoWindow=true, RedirectStandardOutput=true,
            RedirectStandardError=true, StandardOutputEncoding=Encoding.UTF8,
            WorkingDirectory=Path.GetDirectoryName(exe)
        };
        foreach (var name in new[]{"DOCKER_HOST","DOCKER_CONTEXT","DOCKER_TLS_VERIFY","DOCKER_CERT_PATH","DOCKER_CONFIG"})
            info.EnvironmentVariables.Remove(name);
        info.EnvironmentVariables["WSL_UTF8"]="1";
        using(var p=Process.Start(info)) {
            bool pull=args.StartsWith(Engine+"pull ",StringComparison.Ordinal);
            var output=pull || args.StartsWith(Engine+"run ",StringComparison.Ordinal)
                ? Listen(p.StandardOutput,pull) : p.StandardOutput.ReadToEndAsync();
            var errors=p.StandardError.ReadToEndAsync();
            if(!p.WaitForExit(seconds*1000)) {
                if(!p.HasExited) p.Kill();
                return null;
            }
            if(!Task.WaitAll(new Task[]{output,errors},3000) || p.ExitCode!=0) return null;
            return output.Result.Replace("\0","").Trim();
        }
    }

    // Only fixed system tools can request elevation. No shell, paths or flags from the user.
    static int RunTool(string file, string args, bool elevated) {
        using(var p=Process.Start(new ProcessStartInfo(file,args){
            WorkingDirectory=Path.GetDirectoryName(file), UseShellExecute=true, Verb=elevated?"runas":"open"
        })) {
            p.WaitForExit();
            return p.ExitCode;
        }
    }

    internal virtual bool FreePort(int port) {
        var socket=new TcpListener(IPAddress.Loopback,port);
        try { socket.ExclusiveAddressUse=true; socket.Start(); return true; }
        catch(SocketException) { return false; }
        finally { socket.Stop(); }
    }

    internal static Step Target(string platform,string volumes,bool free) {
        if(platform==null) return Step.Start;
        if(!Regex.IsMatch(platform,@"^linux (x86_64|amd64|arm64|aarch64)$")||volumes==null)
            return Step.Error;
        if(volumes.Split('\n').Any(v=>v.Trim()==Volume)) return Step.Existing;
        return free ? Step.Install : Step.Port;
    }

    internal static string Ticket(string output,string address=Url) {
        if(output==null || !output.Contains("Open "+address+" and enter the one-time setup code")) return null;
        var found=Regex.Matches(output,@"(?m)^([a-zA-Z0-9_-]{32})\r?$");
        return found.Count==1 ? found[0].Groups[1].Value : null;
    }

    protected virtual string Docker(string args,int timeout=15) { return Read(cli,Engine+args,timeout); }
    internal static Step Prerequisite(string version,bool desktopInstalled,bool manager) {
        if(version==null) return Step.Wsl;
        var match=Regex.Match(version,@"\d+\.\d+\.\d+");
        if(!match.Success || new Version(match.Value)<new Version(2,1,5)) return Step.Update;
        return desktopInstalled?Step.Wait:(manager?Step.Docker:Step.Store);
    }

    protected virtual Step Inspect() {
        desktop=cli=null;
        var build=Convert.ToInt32(Registry.GetValue(@"HKEY_LOCAL_MACHINE\SOFTWARE\Microsoft\Windows NT\CurrentVersion","CurrentBuildNumber","0"));
        if(!Environment.Is64BitOperatingSystem || build<19045) return Step.Windows;
        foreach(var root in Roots) {
            var app=Path.Combine(root,"Docker Desktop.exe");
            if(!File.Exists(app)) continue;
            desktop=app;
            cli=Path.Combine(root,@"resources\bin\docker.exe");
            if(!File.Exists(cli)) return Step.Error;
            var platform=Docker("info --format \"{{.OSType}} {{.Architecture}}\"");
            if(platform!=null) {
                var target=Resolve(platform,Docker("volume ls --format \"{{.Name}}\""));
                Disk=Storage.CurrentDisk();
                if(target==Step.Install && !Storage.Matches(SelectedDrive,Disk)) return Step.Mismatch;
                return target;
            }
            if(!Process.GetProcessesByName("Docker Desktop").Any()) return Step.Start;
            break;
        }
        var version=File.Exists(Wsl)?Read(Wsl,"--version",15):null;
        return Prerequisite(version,desktop!=null,File.Exists(Manager));
    }

    internal Step Upgrade(bool german) {
        var target=Selected;
        Archive=null;
        if(!Preview.Updates || target==null || target.State!=Step.Installed) return Step.Error;
        if(Inspect()!=Step.Installed || !target.Same(Selected)) return Step.Existing;
        if(Docker("pull "+Image,1800)==null) return Step.Download;
        if(Inspect()!=Step.Installed || !target.Same(Selected)) return Step.Existing;
        string command="run --rm --pull=never -v /var/run/docker.sock:/var/run/docker.sock "+Image+
            " update --name "+target.Name+" --lang "+(german?"de":"en");
        if(Docker(command,2700)==null) return Step.Interrupted;
        Selected=null;
        return Step.Updated;
    }

    internal virtual Step Advance(Step requested) {
        var now=Inspect();
        if(now!=requested) return now;
        if(now==Step.Stopped) {
            if(Selected==null || Selected.Version==null || !FreePort(Selected.Port)) return Step.StartFailed;
            if(Docker("run --rm --pull=never -v /var/run/docker.sock:/var/run/docker.sock "+Controller+" start"+Argument,900)==null)
                return Step.StartFailed;
            return Inspect();
        }
        if(now==Step.Installed) {
            if(Selected!=null && Selected.Version==null) return Step.Closed;
            var ticket=Docker("run --rm --pull=never -v /var/run/docker.sock:/var/run/docker.sock "+Controller+" code"+Argument,120);
            Code=ticket!=null && Regex.IsMatch(ticket,@"\A[a-zA-Z0-9_-]{32}\z")?ticket:null;
            return Code==null?Step.Closed:Step.Ready;
        }
        if(now==Step.Update || now==Step.Wsl) {
            if(!File.Exists(Wsl)) return Step.Windows;
            int result=RunTool(Wsl,now==Step.Update?"--update":"--install --no-distribution",true);
            if(result==3010) return Step.Restart;
            return Inspect();
        }
        if(now==Step.Store) {
            Process.Start("ms-windows-store://pdp/?ProductId=9NBLGGH4NNS1");
            return Step.Check;
        }
        if(now==Step.Docker) {
            // Let Docker show its own agreement. Never accept terms for the customer.
            if(!Storage.CheckNewDrive(SelectedDrive)) return Step.Drive;
            int result=RunTool(Manager,Storage.DockerArgs(SelectedDrive),false);
            if(result==3010) return Step.Restart;
            now=Inspect();
        }
        if(now==Step.Start) {
            Process.Start(new ProcessStartInfo(desktop){WorkingDirectory=Path.GetDirectoryName(desktop)});
            now=Step.Wait;
        }
        if(now==Step.Wait) {
            for(int i=0;i<45;i++) {
                Thread.Sleep(2000);
                if(Docker("info --format \"{{.OSType}}\"",4)=="linux") return Inspect();
            }
            return Step.Wait;
        }
        if(now!=Step.Install || requested!=Step.Install) return now;
        // Refuse to run a different image, even if a mutable tag changes.
        Phase=1;
        if(Docker("pull "+Image,1800)==null) return Step.Download;
        now=Inspect();
        if(now!=Step.Install) return now;
        Phase=2;
        var output=Docker("run --rm --pull=never -v /var/run/docker.sock:/var/run/docker.sock "+Image+" install"+Argument+
            (Selected==null?"":" --origin "+Address),2700);
        Code=Ticket(output,Address);
        if(Code!=null) Selected=new LocalApp(Name,Selected==null?3100:Selected.Port,Step.Installed);
        return Code==null ? Step.Error : Step.Ready;
    }
    [STAThread] static void Main() {
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        bool owner;
        using(var gate=new Mutex(true,@"Local\CrawlFoundrySetup005",out owner)){
            bool de=CultureInfo.CurrentUICulture.TwoLetterISOLanguageName=="de";
            if(owner) Application.Run(new Setup(new Machine(),de));
            else MessageBox.Show(de?"Ein Setup-Fenster ist bereits geöffnet. Schließe es und öffne diese Datei erneut. Die Installation bleibt erhalten.":"A setup window is already open. Close it and open this file again. Your installation will be preserved.","Crawl Foundry");
        }
    }
}
