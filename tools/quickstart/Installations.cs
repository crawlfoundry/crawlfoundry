using System;
using System.Collections.Generic;
using System.Globalization;
using System.Linq;
using System.Text.RegularExpressions;

// Only labeled volumes mounted by the matching loopback proxy are actionable.
sealed class LocalApp {
    internal readonly string Name;
    internal readonly int Port;
    internal readonly string Version;
    internal readonly Step State;
    internal string Address { get {return "http://127.0.0.1:"+Port.ToString(CultureInfo.InvariantCulture);} }
    internal string Argument { get {return Name=="crawlfoundry"?"":" --name "+Name;} }
    internal LocalApp(string name,int port,Step state,string version=Preview.Version) {
        if(!ValidName(name) || port<1024 || port>65535) throw new ArgumentException();
        Name=name; Port=port; State=state; Version=version;
    }
    internal static bool ValidName(string name) {
        return Regex.IsMatch(name,@"\A[a-z0-9][a-z0-9_.-]{0,62}\z");
    }
    internal bool Same(LocalApp other) {
        return other!=null && Name==other.Name && Port==other.Port && Version==other.Version;
    }
    internal static LocalApp Suggest(string[] volumes,LocalApp[] apps,Func<int,bool> free) {
        int n=2;
        while(volumes.Contains("crawlfoundry-"+n)) n++;
        for(int p=3101;p<=3200;p++)
            if(!apps.Any(x=>x.Port==p) && free(p))
                return new LocalApp("crawlfoundry-"+n,p,Step.Install);
        return null;
    }
    internal static LocalApp[] Parse(string mounts,string proxies,Func<string,string> version=null) {
        var list=new List<LocalApp>();
        foreach(string row in mounts.Split('\n')) {
            var volume=row.Trim().Split('|');
            if(volume.Length!=2 || !ValidName(volume[0]) || !volume[1].StartsWith("/")) continue;
            var rows=proxies.Split('\n').Select(r=>r.Trim().Split('|')).Where(f=>
                f.Length>=3 && f[1]=="bind" && f[2]==volume[1]+"/instance/Caddyfile").ToArray();
            if(rows.Length!=1) continue;
            var fields=rows[0];
            int port;
            if(fields.Length!=(version==null?6:7) || fields[4]!="127.0.0.1" ||
                !int.TryParse(fields[5],NumberStyles.None,CultureInfo.InvariantCulture,out port) ||
                port<1024 || port>65535 || fields[3]!=port+"/tcp") continue;
            if(fields[0]=="running" || fields[0]=="exited" || fields[0]=="created")
                list.Add(new LocalApp(volume[0],port,fields[0]=="running"?Step.Installed:Step.Stopped,
                    version==null?null:version(fields[6])));
        }
        return list.OrderBy(x=>x.Name!="crawlfoundry").ThenBy(x=>x.Port).ToArray();
    }
}

partial class Machine {
    internal LocalApp[] Apps=new LocalApp[0];
    internal LocalApp Selected;
    internal string[] Volumes=new string[0];
    internal string Address { get {return Selected==null?Url:Selected.Address;} }
    internal string Name { get {return Selected==null?Volume:Selected.Name;} }
    string Argument { get {return Selected==null?"":Selected.Argument;} }

    // Never use a container-provided image as an installer command.
    string InstalledVersion(string proxy) {
        if(!Regex.IsMatch(proxy,@"\A/cf[0-9a-f]{16}-proxy-1\z")) return null;
        var app=Docker("inspect --format \"{{.Config.Image}}\" "+proxy.Substring(1,18)+"-app-1");
        if(Preview.Updates && app==Preview.App) return Preview.Version;
        switch(app) {
        case "ghcr.io/crawlfoundry/app@sha256:1a5e9f1f2d7715b08b8092445a2131a2284187679ef9df280c7ed8ec929eb5e4": return "0.0.5";
        case "ghcr.io/crawlfoundry/app@sha256:84cfe4230c694af9780c6aee65fb9cb63a8ef82a6600b2dbf546f7b7bc76a0e7": return "0.0.6";
        default: return null;
        }
    }

    internal LocalApp[] Discover() {
        string names=Docker("volume ls --filter label=org.crawlfoundry.installation=1 --format \"{{.Name}}\"");
        if(names==null) throw new InvalidOperationException();
        var safe=names.Split('\n').Select(s=>s.Trim()).Where(LocalApp.ValidName).ToArray();
        if(safe.Length==0) return new LocalApp[0];
        string mounts=Docker("volume inspect --format \"{{.Name}}|{{.Mountpoint}}\" "+String.Join(" ",safe));
        string ids=Docker("ps -a --filter label=com.docker.compose.service=proxy --format \"{{.ID}}\"");
        if(mounts==null || ids==null) throw new InvalidOperationException();
        if(ids=="") return new LocalApp[0];
        var proxies=ids.Split('\n').Select(s=>s.Trim()).ToArray();
        if(proxies.Any(id=>!Regex.IsMatch(id,@"\A[a-f0-9]{12}\z"))) throw new InvalidOperationException();
        const string format="{{.State.Status}}|{{range .Mounts}}{{if eq .Destination \\\"/etc/caddy/Caddyfile\\\"}}{{.Type}}|{{.Source}}{{end}}{{end}}|{{range $p, $b := .HostConfig.PortBindings}}{{range $b}}{{$p}}|{{.HostIp}}|{{.HostPort}}{{end}}{{end}}|{{.Name}}";
        string bindings=Docker("inspect --format \""+format+"\" "+String.Join(" ",proxies));
        if(bindings==null) throw new InvalidOperationException();
        return LocalApp.Parse(mounts,bindings,InstalledVersion);
    }

    internal Step Resolve(string platform,string volumes) {
        if(volumes==null || Target(platform,volumes,true)==Step.Error) return Step.Error;
        Volumes=volumes.Split('\n').Select(v=>v.Trim()).ToArray();
        Apps=Discover();
        if(Selected!=null && Selected.State==Step.Install) {
            if(Volumes.Contains(Name) || Apps.Any(a=>a.Port==Selected.Port)){
                Selected=null;
                return Step.Existing;
            }
            return FreePort(Selected.Port)?Step.Install:Step.Port;
        }
        if(Selected!=null) {
            var match=Apps.FirstOrDefault(x=>x.Same(Selected));
            if(match==null){Selected=null;return Step.Existing;}
            Selected=match;
            return match.State;
        }
        if(Apps.Length>0) {
            Selected=Apps[0];
            return Selected.State;
        }
        return Target(platform,volumes,FreePort(3100));
    }
}
