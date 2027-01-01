using System;
using System.Collections.Generic;
using System.Drawing;
using System.IO;
using System.Linq;
using System.Windows.Forms;

// No host inspection, Docker, real setup code, package manager or visible window.
sealed class SetupTests : Machine {
    const string Sample="0123456789abcdef0123456789abcdef";
    const string Output="Open "+Url+" and enter the one-time setup code (15 minutes).\r\n"+Sample+"\r\n";
    readonly Queue<Step> steps=new Queue<Step>();
    int pulls, installs, checks;
    bool offline;
    string image, owner="/volume/instance/Caddyfile", request="0123456789abcdef0123456789abcdef";
    int renewed,starts,upgrades;
    bool available=true;
    internal override bool FreePort(int port){return available;}

    protected override Step Inspect(){ return steps.Dequeue(); }
    protected override string Docker(string args,int timeout) {
        if(args=="run --rm --pull=never -v /var/run/docker.sock:/var/run/docker.sock "+image+" update --name site-2 --lang de"){
            upgrades++;
            return upgrades==1?null:"";
        }
        if(args.StartsWith("volume ls --filter ")) return "crawlfoundry";
        if(args.StartsWith("volume inspect ")) return "crawlfoundry|/volume";
        if(args.StartsWith("ps -a --filter ")) return "000000000000";
        if(args.EndsWith(" cf0000000000000000-app-1")) return "ghcr.io/crawlfoundry/app@sha256:1a5e9f1f2d7715b08b8092445a2131a2284187679ef9df280c7ed8ec929eb5e4";
        if(args.StartsWith("inspect --format ")) return "running|bind|"+owner+"|3100/tcp|127.0.0.1|3100|/cf0000000000000000-proxy-1";
        if(args=="run --rm --pull=never -v /var/run/docker.sock:/var/run/docker.sock ghcr.io/crawlfoundry/crawlfoundry@sha256:1c76a60e6fe5ca6d3627638cf8c9226448e2a41d402069c32a4d2405ac2f5743 code") return Sample;
        if(args=="run --rm --pull=never -v /var/run/docker.sock:/var/run/docker.sock "+image+" install --name crawlfoundry-3 --origin http://127.0.0.1:3103"){
            installs++;
            return Output.Replace("3100","3103");
        }
        if(args=="run --rm --pull=never -v /var/run/docker.sock:/var/run/docker.sock "+image+" code") {
            renewed++;
            return request;
        }
        if(args=="run --rm --pull=never -v /var/run/docker.sock:/var/run/docker.sock "+image+" start --name crawlfoundry-3"){
            starts++;
            return "";
        }
        if(args=="run --rm --pull=never -v /var/run/docker.sock:/var/run/docker.sock "+image+" code --name crawlfoundry-3")
            return Sample;
        if(args.StartsWith("pull ghcr.io/crawlfoundry/crawlfoundry@sha256:")) {
            pulls++;
            image=args.Substring(5);
            return offline?null:"ok";
        }
        if(image==null || args!="run --rm --pull=never -v /var/run/docker.sock:/var/run/docker.sock "+image+" install")
            throw new Exception("Unexpected Docker action");
        installs++;
        return Output;
    }

    void Check(bool ok,string name){
        if(!ok) throw new Exception(name);
        checks++;
    }

    void Test(){
        Check(Prerequisite(null,false,true)==Step.Wsl,"WSL missing");
        Check(Prerequisite("WSL: 2.1.4.0",false,true)==Step.Update,"WSL outdated");
        Check(Prerequisite("WSL: 2.1.5.0",false,false)==Step.Store,"no WinGet");
        Check(Prerequisite("WSL: 2.1.5.0",false,true)==Step.Docker,"Docker missing");
        Check(Prerequisite("WSL: 2.3.0",true,false)==Step.Wait,"Docker starting");
        Check(Target(null,null,true)==Step.Start,"offline");
        Check(Target("windows amd64","",true)==Step.Error,"Windows containers");
        Check(Target("linux armv7","",true)==Step.Error,"architecture");
        Check(Target("linux amd64",null,true)==Step.Error,"unknown volumes");
        Check(Target("linux aarch64","abc\r\ncrawlfoundry\r\nfoo",false)==Step.Existing,"preserve");
        Check(Target("linux x86_64","other",false)==Step.Port,"port in use");
        Check(Target("linux arm64","crawlfoundry-connect-005",true)==Step.Install,"separate volume");
        Check(Ticket(Output)==Sample,"ticket");
        Check(Ticket(Output+Sample)==null,"ambiguous");
        Check(Ticket(Output.Replace("3100","3200"))==null,"wrong instance");
        Check(Ticket(Sample)==null && Ticket(null)==null,"unrelated output");
        Check(Storage.DockerArgs(null).IndexOf("data-root")<0,"default unchanged");
        Check(Storage.DockerArgs(@"E:\").Contains(@"--wsl-default-data-root=E:\CrawlFoundry-Docker"),"alternate disk");
        bool invalid=false;
        try {Storage.Target("X:\\\" --accept-license");}catch(ArgumentException){invalid=true;}
        Check(invalid,"drive only");
        Check(!Storage.Matches(@"E:\",null),"missing disk");
        Check(!Storage.Matches(@"E:\",@"C:\Docker\docker_data.vhdx"),"wrong drive");
        Check(!Storage.Matches(@"E:\",@"E:\CrawlFoundry-Docker-old\docker_data.vhdx"),"wrong directory");
        Check(Storage.Matches(@"E:\",@"E:\CrawlFoundry-Docker\disk\docker_data.vhdx"),"disk found");
        Check(Marker(Sample)==0 && Marker("Starting services with extra text")==0,"ignore unknown log output");
        Check(Marker("Starting isolated database")==3 && Marker("Installing schema")==4 &&
            Marker("Starting services")==5 && Marker("JavaScript rendering: on")==6,"stage mapping");
        var logs="Starting isolated database\nprivate-log\nInstalling schema\nStarting services\n"+Output;
        string publicLines=Listen(new StringReader(logs),false).Result;
        Check(Phase==5 && Ticket(publicLines)==Sample && !publicLines.Contains("private-log"),"streamed stages and code");
        Check(Listen(new StringReader("123456789012: Pull complete\n"+Sample),true).Result=="" &&
            Layers==1,"download progress");
        steps.Enqueue(Step.Install);
        Check(Advance(Step.Check)==Step.Install && pulls==0 && installs==0,"explicit consent");
        steps.Enqueue(Step.Docker);
        Check(Advance(Step.Install)==Step.Docker && pulls==0,"state changed");
        steps.Enqueue(Step.Install);
        offline=true;
        Check(Advance(Step.Install)==Step.Download && installs==0,"download failed");
        offline=false;
        steps.Enqueue(Step.Install); steps.Enqueue(Step.Existing);
        Check(Advance(Step.Install)==Step.Existing && installs==0,"race after pull");
        steps.Enqueue(Step.Install); steps.Enqueue(Step.Install);
        Check(Advance(Step.Install)==Step.Ready && installs==1 && Code==Sample,"ready");
        Selected=Discover().Single();
        Check(Selected.Version=="0.0.5","identify installed preview");
        steps.Enqueue(Step.Installed);
        Check(Advance(Step.Installed)==Step.Ready && Code==Sample && renewed==0,"use original controller");
        Selected=null;
        owner="/other/instance/Caddyfile";
        Check(Discover().Length==0,"unrelated port");
        steps.Enqueue(Step.Installed);
        Check(Advance(Step.Check)==Step.Installed && renewed==0,"no implicit reissue");
        steps.Enqueue(Step.Existing);
        Check(Advance(Step.Installed)==Step.Existing && renewed==0,"recheck before reissue");
        steps.Enqueue(Step.Installed);
        Check(Advance(Step.Installed)==Step.Ready && Code==Sample && installs==1,"renew without install");
        steps.Enqueue(Step.Installed);
        request=Sample+"\n"+Sample;
        Check(Advance(Step.Installed)==Step.Closed && Code==null,"invalid reissue");
        const string mounts="crawlfoundry|/volume\ncrawlfoundry-2|/other";
        const string proxy="running|bind|/volume/instance/Caddyfile|3100/tcp|127.0.0.1|3100";
        Apps=LocalApp.Parse(mounts,proxy+"\nexited|bind|/other/instance/Caddyfile|3102/tcp|127.0.0.1|3102");
        Check(Apps.Length==2 && Apps[0].State==Step.Installed && Apps[1].State==Step.Stopped,"local options");
        Check(LocalApp.Parse(mounts,proxy.Replace("127.0.0.1","0.0.0.0")).Length==0,"public bind");
        Check(LocalApp.Parse(mounts,proxy.Replace("3100/tcp","8888/tcp")).Length==0,"different port");
        Check(LocalApp.Parse(mounts,proxy+"\n"+proxy).Length==0,"ambiguous mount");
        Check(!LocalApp.ValidName("a --name b") && !LocalApp.ValidName("../path"),"unsafe name");
        Check(LocalApp.Suggest(new string[0],Apps,p=>false)==null,"no free port");
        var fresh=LocalApp.Suggest(new[]{"crawlfoundry","crawlfoundry-2"},Apps,p=>p!=3101);
        Check(fresh.Name=="crawlfoundry-3" && fresh.Port==3103,"skip busy and stopped");
        Selected=fresh;
        Check(Resolve("linux amd64","crawlfoundry-3")==Step.Existing,"protect concurrent creation");
        Selected=fresh;
        steps.Enqueue(Step.Install); steps.Enqueue(Step.Install);
        Check(Advance(Step.Install)==Step.Ready && Code==Sample && installs==2,"separate install");
        Check(Ticket(Output,Address)==null && Selected.Argument==" --name crawlfoundry-3","scoped commands and ticket");
        steps.Enqueue(Step.Installed);
        Check(Advance(Step.Installed)==Step.Ready && Code==Sample && renewed==2,"renew selected only");
        Selected=new LocalApp("crawlfoundry-3",3103,Step.Stopped);
        available=false;
        steps.Enqueue(Step.Stopped);
        Check(Advance(Step.Stopped)==Step.StartFailed && starts==0,"blocked restart");
        available=true;
        steps.Enqueue(Step.Stopped); steps.Enqueue(Step.Installed);
        Check(Advance(Step.Stopped)==Step.Installed && starts==1 && installs==2,"start without reinstall");
        if(Preview.Updates) {
            Selected=new LocalApp("site-2",3103,Step.Installed,"0.0.6");
            steps.Enqueue(Step.Installed); steps.Enqueue(Step.Existing);
            Check(Upgrade(true)==Step.Existing && upgrades==0,"recheck selection after pull");
            steps.Enqueue(Step.Installed); steps.Enqueue(Step.Installed);
            Check(Upgrade(true)==Step.Interrupted && upgrades==1,"failed update");
            steps.Enqueue(Step.Installed); steps.Enqueue(Step.Installed);
            Check(Upgrade(true)==Step.Updated && upgrades==2 && installs==2,"retry without installing");
        }
        Selected=new LocalApp("crawlfoundry",3100,Step.Installed);
        Apps=new[]{Selected,new LocalApp("crawlfoundry-connect-005",3200,Step.Installed)};
    }

    [STAThread] static void Main(string[] args) {
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        var machine=new SetupTests();
        machine.Test();
        int screens=0;
        foreach(bool de in new[]{true,false}) {
            machine.Selected=new LocalApp("crawlfoundry-2",3102,Step.Install);
            using(var preview=new Setup(machine,de)){
                preview.TopLevel=false;
                preview.ShowStep(Step.Install);
                preview.Visible=true;
                preview.CreateControl();
                bool address=false;
                foreach(Control item in preview.Controls)
                    if(item.Visible && item.Text.Contains("http://127.0.0.1:3102") && item.Text.Contains("crawlfoundry-2")) address=true;
                machine.Check(address,"preview identifies destination");
                using(var bitmap=new Bitmap(preview.Width,preview.Height)){
                    preview.DrawToBitmap(bitmap,new Rectangle(Point.Empty,preview.Size));
                    if(args.Length==1 && de) bitmap.Save(Path.Combine(args[0],"Additional.png"),System.Drawing.Imaging.ImageFormat.Png);
                }
                screens++;
            }
            machine.Selected=null;
            foreach(Step step in Enum.GetValues(typeof(Step))) {
                using(var form=new Setup(machine,de)) {
                    form.TopLevel=false;
                    if(step==Step.Installed || step==Step.Stopped){
                        machine.Selected=new LocalApp("crawlfoundry",3100,step);
                        machine.Apps[0]=machine.Selected;
                    }
                    if(step==Step.Check){
                        form.Waiting(Step.Install);
                        machine.Phase=5;
                        form.UpdateProgress(47);
                        form.UpdateProgress(59);
                    } else form.ShowStep(step);
                    form.Visible=true;
                    form.CreateControl();
                    int labels=0;
                    if(step==Step.Ready || step==Step.Installed || step==Step.Stopped || step==Step.Existing) {
                        int actions=0;
                        foreach(Control c in form.Controls){
                            if(!c.Visible || (!(c is Button) && !(c is TextBox))) continue;
                            if(c.AccessibleName!=null && c is Button)
                                machine.Check(c.Text.Contains("http://127.0.0.1:3100"),"active address");
                            foreach(Control other in form.Controls)
                                if(other!=c && other.Visible && other.Bounds.IntersectsWith(c.Bounds))
                                    throw new Exception("Overlap "+step+" "+c.GetType().Name+c.Bounds+" with "+other.GetType().Name+other.Bounds+" "+other.Name);
                            if(form.GetChildAtPoint(new Point(c.Left+c.Width/2,c.Top+c.Height/2))!=c)
                                throw new Exception("Cannot click setup control");
                            if(c is TextBox && (c.Text!=Sample ||
                                TextRenderer.MeasureText(c.Text,c.Font).Width>c.ClientSize.Width))
                                throw new Exception("Clipped code");
                            actions++;
                        }
                        machine.Check(actions==(step==Step.Installed?(Preview.Updates?5:4):step==Step.Existing?2:3),"visible setup controls");
                    }
                    foreach(Control control in form.Controls) {
                        if(!control.Visible || !(control is Label)) continue;
                        if(control.Text.Length>0) labels++;
                        var size=TextRenderer.MeasureText(control.Text,control.Font,
                            new Size(control.Width,999),TextFormatFlags.WordBreak);
                        if(size.Height>control.Height) throw new Exception("Clipped label in "+step+" "+control.Text);
                    }
                    if(labels<6) throw new Exception("Missing labels");
                    using(var bitmap=new Bitmap(form.Width,form.Height)){
                        form.DrawToBitmap(bitmap,new Rectangle(Point.Empty,form.Size));
                        if(args.Length==1 && de)
                            bitmap.Save(Path.Combine(args[0],step+".png"),System.Drawing.Imaging.ImageFormat.Png);
                    }
                    screens++;
                }
            }
        }
        Console.WriteLine("{0} checks passed, {1} screens rendered offline",machine.checks,screens);
    }
}
