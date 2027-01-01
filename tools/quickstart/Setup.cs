using System;
using System.Drawing;
using System.IO;
using System.Linq;
using System.Diagnostics;
using System.Threading.Tasks;
using System.Windows.Forms;

sealed class Setup : Form {
    readonly Machine machine;
    readonly bool german;
    readonly Color ink=Color.FromArgb(22,39,49), muted=Color.FromArgb(79,98,110), teal=Color.FromArgb(0,104,89);
    readonly Label title=new Label(), note=new Label(), stage=new Label(), message=new Label();
    readonly Button next=new Button(), copy=new Button(), renew=new Button();
    readonly Button choices=new Button{TextAlign=ContentAlignment.MiddleLeft,AutoEllipsis=true};
    readonly Label hint=new Label();
    readonly Button add=new Button();
    readonly Button upgrade=new Button();
    readonly LinkLabel back=new LinkLabel();
    readonly TextBox code=new TextBox();
    readonly ProgressBar busy=new ProgressBar();
    readonly Label runtime=new Label();
    readonly Panel phases=new Panel();
    readonly LinkLabel location=new LinkLabel();
    readonly Timer ticker=new Timer{Interval=500};
    readonly Stopwatch elapsed=new Stopwatch();
    int lastPhase,lastLayers,lastUpdate;
    Step current;
    bool working;
    string T(string de,string en){return german?de:en;}

    public Setup(Machine target,bool de) {
        machine=target;
        german=de;
        Text="Crawl Foundry · Setup";
        Font=new Font("Segoe UI",10);
        BackColor=Color.White;
        ForeColor=ink;
        StartPosition=FormStartPosition.CenterScreen;
        FormBorderStyle=FormBorderStyle.FixedSingle;
        MaximizeBox=false;
        ClientSize=new Size(628,460);
        AutoScaleDimensions=new SizeF(96,96);
        AutoScaleMode=AutoScaleMode.Dpi;
        Put(new Label{Text="Crawl Foundry",Font=new Font("Segoe UI",14,FontStyle.Bold)},32,23,290,38);
        Put(new Label{Text=T("Vorabversion","Preview")+"  "+Preview.Version,ForeColor=muted,TextAlign=ContentAlignment.TopRight},355,28,241,26);
        Put(new Label{BackColor=Color.FromArgb(225,232,233)},0,78,628,1);
        stage.ForeColor=teal;
        stage.Font=new Font(Font,FontStyle.Bold);
        Put(stage,32,104,565,27);
        title.Font=new Font("Segoe UI",19,FontStyle.Bold);
        Put(title,29,133,575,51);
        note.ForeColor=muted;
        note.Font=new Font("Segoe UI",11);
        Put(note,32,194,564,80);
        message.ForeColor=teal;
        Put(message,32,301,564,37);
        code.ReadOnly=true;
        code.Font=new Font("Consolas",13);
        code.AccessibleName=T("Einrichtungscode","Setup code");
        Put(code,34,307,391,37);
        copy.Text=T("Code kopieren","Copy code");
        Put(copy,435,303,160,36);
        renew.Text=T("Neuen Code anfordern","Get a new code");
        renew.Visible=false;
        Put(renew,34,286,260,40);
        choices.AccessibleName=T("Lokale Installation","Local installation");
        Put(choices,34,193,560,38);
        hint.ForeColor=muted;
        Put(hint,32,236,564,46);
        choices.Click+=(s,e)=>{
            if(working) return;
            var menu=new ContextMenuStrip();
            foreach(var app in machine.Apps) {
                var item=new ToolStripMenuItem(Caption(app));
                item.Checked=app.Same(machine.Selected);
                item.Click+=(sender,ev)=>{
                    machine.Selected=app;
                    ShowStep(app.State);
                };
                menu.Items.Add(item);
            }
            menu.Closed+=(sender,ev)=>BeginInvoke(new Action(menu.Dispose));
            menu.Show(choices,0,choices.Height);
        };
        add.Text=T("+ Weitere Installation","+ Add installation");
        Put(add,306,286,288,40);
        upgrade.Text=T("Update prüfen","Check for update");
        upgrade.Visible=false;
        Put(upgrade,34,385,196,48);
        upgrade.Click+=async(s,e)=>{
            if(working || current!=Step.Installed || machine.Selected==null) return;
            if(MessageBox.Show(this,T(
                "Falls ein Update nötig ist, sichert und prüft der Assistent deine Daten. Die Dienste starten neu. Hast du den Schlüssel getrennt aufbewahrt und möchtest du fortfahren?",
                "If needed, setup will back up your data, verify the backup and update the app. Services will restart. Have you stored the key separately and want to continue?"),
                machine.Name+" · "+machine.Address+" → "+Preview.Version,MessageBoxButtons.YesNo,MessageBoxIcon.Question,MessageBoxDefaultButton.Button2)==DialogResult.Yes){
                current=Step.Upgrade;
                await Go();
            }
        };
        add.Click+=(s,e)=>{
            var proposal=LocalApp.Suggest(machine.Volumes,machine.Apps,machine.FreePort);
            if(proposal==null) {
                MessageBox.Show(this,T("Keine freie lokale Adresse gefunden. Schließe ungenutzte Anwendungen und prüfe erneut.","No free local address found. Close unused apps and check again."),Text);
                return;
            }
            machine.Selected=proposal;
            ShowStep(Step.Install);
        };
        back.LinkColor=teal;
        back.TextAlign=ContentAlignment.TopRight;
        Put(back,451,339,143,30);
        back.Click+=async(s,e)=>{
            if(current!=Step.Installed && current!=Step.Stopped) machine.Selected=null;
            current=Step.Check;
            await Go();
        };
        choices.Visible=hint.Visible=back.Visible=add.Visible=false;
        renew.Click+=async(s,e)=>{
            if(working || current!=Step.Installed || machine.Selected==null) return;
            if(MessageBox.Show(this,T(
                "Der bisherige Code wird ungültig. Der Assistent verwendet Docker auf diesem PC. Ein neuer Code ist nur vor der ersten Kontoerstellung möglich. Jetzt anfordern?",
                "This invalidates the previous code. Setup will use Docker on this PC. Only available before the first account is created. Request a new code?"),
                machine.Name+" · "+machine.Address,MessageBoxButtons.YesNo,MessageBoxIcon.Question,MessageBoxDefaultButton.Button2)==DialogResult.Yes)
                await Go(true);
        };
        copy.Click+=(s,e)=>{
            try {Clipboard.SetText(code.Text); copy.Text=T("Kopiert","Copied");}
            catch {code.Focus();code.SelectAll();}
        };
        code.Visible=copy.Visible=false;
        busy.Visible=false;
        Put(busy,34,282,558,10);
        runtime.BackColor=Color.FromArgb(229,246,242);
        runtime.ForeColor=teal;
        runtime.TextAlign=ContentAlignment.MiddleCenter;
        runtime.Font=new Font(Font,FontStyle.Bold);
        runtime.Visible=phases.Visible=false;
        Put(runtime,244,385,350,48);
        Put(phases,34,276,558,12);
        phases.Paint+=(s,e)=>{
            int unit=phases.Width/6;
            for(int i=0;i<6;i++) {
                using(var brush=new SolidBrush(i+1<lastPhase?teal:
                    i+1==lastPhase?Color.FromArgb(73,186,159):Color.FromArgb(222,232,231)))
                    e.Graphics.FillRectangle(brush,i*unit,0,unit-4,phases.Height);
            }
        };
        location.LinkColor=teal;
        location.LinkBehavior=LinkBehavior.HoverUnderline;
        Put(location,32,339,414,30);
        location.Click+=(s,e)=>ChooseStorage();
        ticker.Tick+=(s,e)=>UpdateProgress((int)elapsed.Elapsed.TotalSeconds);
        FormClosed+=(s,e)=>ticker.Dispose();
        var help=new LinkLabel{Text=T("Hilfe zur Einrichtung","Setup help"),LinkColor=teal,LinkBehavior=LinkBehavior.HoverUnderline};
        Put(help,32,400,178,28);
        upgrade.VisibleChanged+=(s,e)=>help.Visible=!upgrade.Visible;
        help.LinkClicked+=(s,e)=>{
            if(current==Step.Existing){
                Open("https://docs.crawlfoundry.com/"+(german?"de/":"")+"manual/installation");
                return;
            }
            MessageBox.Show(this,T(
                "1. Öffne diese Datei nach einem Windows-Neustart erneut. Bereits installierte Komponenten werden erkannt.\n\n2. Docker speichert deine Daten auf diesem PC. Du kannst den Downloadordner später verschieben. Behalte die Speicher in Docker.\n\n3. Kopiere den Einrichtungscode und wähle „Im Browser einrichten“. Erstelle dort dein lokales Konto. Connect ist freiwillig.\n\nSpäter erreichst du die App bei laufendem Docker unter ",
                "1. After a Windows restart, open this file again. Setup detects installed components.\n\n2. Docker keeps your data on this PC. You can move the download folder later. Keep your Docker volumes.\n\n3. Copy the setup code and select “Set up in browser”. Create a local account there. Connect is optional.\n\nWhen Docker is running, return to ")+Machine.Url,
                Text,MessageBoxButtons.OK,MessageBoxIcon.Information);
        };
        next.BackColor=teal;
        next.ForeColor=Color.White;
        next.Font=new Font(Font,FontStyle.Bold);
        next.FlatStyle=FlatStyle.Flat;
        next.FlatAppearance.BorderSize=0;
        Put(next,244,385,350,48);
        next.Click+=async(s,e)=>await Go();
        Shown+=async(s,e)=>{if(TopLevel) await Go();};
        FormClosing+=(s,e)=>{
            if(working && (current==Step.Install || current==Step.Stopped || current==Step.Upgrade) && e.CloseReason==CloseReason.UserClosing){
                e.Cancel=true;
                message.Text=T("Bitte warte, bis Docker fertig ist.","Please wait for Docker to finish.");
            }
        };
        var expire=new Timer{Interval=15*60*1000};
        expire.Tick+=(s,e)=>{
            expire.Stop(); code.Clear(); machine.Code=null;
            ShowStep(Step.Installed);
            hint.Text=T("Der Code ist abgelaufen. Falls du noch kein Konto angelegt hast, fordere einen neuen Code an.","Your code expired. If you have not created an account yet, request another code.");
        };
        code.VisibleChanged+=(s,e)=>{if(code.Visible) expire.Start();};
        FormClosed+=(s,e)=>expire.Dispose();
    }

    void Put(Control c,int x,int y,int w,int h) {c.SetBounds(x,y,w,h); Controls.Add(c);}
    void Open(string url) {
        try {Process.Start(url);} catch {note.Text=url;}
    }
    void Page(int step,string heading,string body,string action) {
        stage.Text=step+" / 3    "+(step==1?T("Computer prüfen","Check computer"):step==2?T("Installation","Installation"):T("Einrichtung","Setup"));
        title.Text=heading; note.Text=body; next.Text=action;
    }
    string Caption(LocalApp app) {
        string state=app.State==Step.Installed?T("Läuft","Running"):T("Gestoppt","Stopped");
        return app.Name+"   ·   "+app.Address+"   ·   "+state+(app.Version==null?"":"   ·   "+app.Version);
    }

    void ChooseStorage() {
        if(working) return;
        if(current!=Step.Docker && current!=Step.Drive) {
            MessageBox.Show(this,T(
                "Docker Desktop verwendet einen gemeinsamen Speicher. Eine Änderung betrifft alle Docker-Projekte auf diesem PC. Sichere sie vor einem Umzug.\n\nÖffne in Docker Desktop „Settings → Resources → Advanced“. Ändere dort „Disk image location“ und warte, bis Docker wieder läuft. Öffne diesen Assistenten erneut. Er verschiebt keine Daten.",
                "Docker Desktop shares one disk across projects. Moving it affects all Docker projects on this PC. Back them up first.\n\nIn Docker Desktop open Settings → Resources → Advanced. Change Disk image location, then wait for Docker to restart. Reopen this wizard. It never moves your data."),
                Text,MessageBoxButtons.OK,MessageBoxIcon.Information);
            return;
        }
        var menu=new ContextMenuStrip();
        menu.Items.Add(T("Docker-Standard","Docker default"),null,(s,e)=>SelectDrive(null));
        foreach(var drive in DriveInfo.GetDrives()){
            if(!Storage.Usable(drive)) continue;
            var name=drive.Name;
            menu.Items.Add(Storage.Label(drive,german),null,(s,e)=>SelectDrive(name));
        }
        menu.Closed+=(s,e)=>BeginInvoke(new Action(menu.Dispose));
        menu.Show(location,0,location.Height);
    }

    void SelectDrive(string drive) {
        machine.SelectedDrive=drive;
        ShowStorage(current);
    }

    void ShowStorage(Step step) {
        bool fresh=step==Step.Docker || step==Step.Drive;
        location.Visible=fresh || step==Step.Install || step==Step.Existing || step==Step.Mismatch || step==Step.Installed || step==Step.Stopped;
        if(fresh){
            location.Text=T("Laufwerk wählen  ·  ","Choose drive  ·  ")+
                (Storage.Target(machine.SelectedDrive)??T("Docker-Standard","Docker default"));
        } else {
            var label=T("Docker-Speicher","Docker storage");
            if(machine.Disk!=null) {
                try { label+="   "+Storage.Label(new DriveInfo(machine.Disk),german); }
                catch(IOException) {}
                catch(UnauthorizedAccessException) {}
            }
            location.Text=label+T("   ·   Speicherort ändern","   ·   Change location");
        }
    }

    internal void UpdateProgress(int seconds) {
        int phase=machine.Phase, layers=machine.Layers;
        if(phase!=lastPhase || layers!=lastLayers) {
            lastUpdate=seconds; lastPhase=phase; lastLayers=layers;
        }
        int idle=seconds-lastUpdate;
        string time=(seconds/60).ToString("00")+":"+(seconds%60).ToString("00");
        runtime.Text=T("Läuft seit ","Elapsed ")+time;
        if(phase==0) return;
        busy.Visible=false;
        phases.Visible=true;
        phases.Invalidate();
        string[] labels=german?
            new[]{"Installer herunterladen","Installationspaket vorbereiten","Datenbank starten","Datenbank einrichten","Lokale Dienste starten","Einrichtungscode anfordern"}:
            new[]{"Downloading installer","Preparing installation package","Starting database","Setting up database","Starting local services","Requesting setup code"};
        note.Text=phase+" / 6    "+labels[phase-1]+"\n"+
            (phase==1 && layers>0 ? layers+T(" Paketteile verfügbar"," layers available") :
            T("Bitte lass dieses Fenster geöffnet.","Please keep this window open."));
        message.Text=idle<90?
            T("Letzter Fortschritt vor ","Last progress ")+idle+T(" Sek."," seconds ago"):
            T("Seit ","No progress for ")+idle+T(" Sek. keine neue Meldung. Prüfe, ob Docker Desktop noch läuft. Starte keine zweite Installation.",
                " seconds. Check whether Docker Desktop is running. Do not start another installation.");
    }

    internal void Waiting(Step step) {
        current=step;
        working=true;
        next.Visible=false;
        runtime.Visible=true;
        upgrade.Visible=renew.Visible=location.Visible=add.Visible=choices.Visible=hint.Visible=back.Visible=false;
        note.Visible=true;
        message.Visible=true;
        machine.Phase=0; machine.Layers=0;
        lastPhase=lastLayers=lastUpdate=0;
        elapsed.Restart(); ticker.Start();
        busy.Style=ProgressBarStyle.Marquee;
        busy.Visible=true;
        message.Text="";
        bool install=current==Step.Install;
        Page(install?2:1,install?T("Crawl Foundry wird installiert","Installing Crawl Foundry"):T("Einrichtung wird geprüft","Checking your setup"),
            install?T("Die geprüfte Version wird geladen. Beim ersten Start kann das einige Minuten dauern.","Downloading the verified version. First startup may take several minutes."):
            T("Falls sich ein weiteres Fenster öffnet, folge den Hinweisen. Die Prüfung geht danach automatisch weiter.","If another window opens, follow its instructions. Checks will resume automatically."),
            T("Bitte warten …","Please wait…"));
        if(step==Step.Stopped) Page(2,T("Dienste werden gestartet","Starting services"),
            T("Die vorhandene Installation wird gestartet. Du kannst sie danach im Browser öffnen.","Starting the existing installation. You can then open it in your browser."),"");
        if(step==Step.Installed) Page(3,T("Neuer Einrichtungscode","New setup code"),
            T("Der Einrichtungscode wird für die gewählte Installation angefordert.","Requesting a code for the selected installation."),"");
        if(step==Step.Upgrade) Page(2,T("Update wird geprüft","Checking for updates"),
            T("Lass das Fenster offen. Die Sicherung und der Neustart können einige Minuten dauern.",
            "Keep this window open. The backup and restart may take several minutes."),"");
        UpdateProgress(0);
    }

    async Task Go(bool replaceCode=false) {
        if(working) return;
        if(current==Step.Stopped && MessageBox.Show(this,
            T("Docker startet die lokalen Dienste für ","Docker will start the local services for ")+machine.Name+" ("+machine.Address+").",
            Text,MessageBoxButtons.OKCancel,MessageBoxIcon.Information)!=DialogResult.OK) return;
        if(current==Step.Ready || current==Step.Closed || (current==Step.Installed && !replaceCode)){
            Open(machine.Address);return;
        }
        Waiting(current);
        Step result;
        try {
            result=await Task.Run(()=>current==Step.Upgrade?machine.Upgrade(german):machine.Advance(current));
        } catch (System.ComponentModel.Win32Exception ex) {
            result=ex.NativeErrorCode==1223 ? current : Step.Error;
        } catch {result=current==Step.Upgrade?Step.Interrupted:Step.Error;}
        if(IsDisposed) return;
        ticker.Stop(); elapsed.Stop();
        busy.Visible=false;
        working=false;
        phases.Visible=runtime.Visible=false;
        next.Visible=true;
        ShowStep(result);
    }

    internal void ShowStep(Step step) {
        var again=T("Erneut prüfen","Check again");
        var old=current;
        current=step;
        message.Text="";
        code.Visible=copy.Visible=renew.Visible=false;
        upgrade.Visible=step==Step.Installed && Preview.Updates && machine.Selected!=null;
        ShowStorage(step);
        bool manage=step==Step.Installed || step==Step.Stopped;
        bool extra=step==Step.Install && machine.Selected!=null;
        note.Visible=!manage;
        bool canAdd=manage || step==Step.Existing || step==Step.Port || step==Step.StartFailed;
        add.Visible=canAdd;
        message.Visible=!canAdd && step!=Step.Ready;
        choices.Visible=hint.Visible=manage;
        back.Visible=manage || extra || step==Step.StartFailed || step==Step.Closed || step==Step.Download || step==Step.Error;
        back.Text=manage?T("Liste neu laden","Refresh list"):T("Zur Auswahl","Back to list");
        if(manage) {
            var selected=machine.Selected;
            if(selected!=null && !machine.Apps.Any(a=>a.Same(selected)))
                machine.Apps=machine.Apps.Concat(new[]{selected}).ToArray();
            choices.Text=selected==null?T("Installation auswählen","Choose an installation"):"  ▼    "+Caption(selected);
        }
        switch(step) {
        case Step.Wsl:
        case Step.Update:
            bool update=step==Step.Update;
            Page(1,update?T("WSL aktualisieren","Update Windows component"):T("Windows vorbereiten","Prepare Windows"),
                T("Docker braucht eine Windows-Komponente namens WSL 2. Windows kann nach Administratorrechten fragen. Falls ein Neustart nötig ist, öffne diese Datei danach erneut.","Docker needs a Windows component called WSL 2. Windows may ask for administrator permission. If a restart is required, reopen this file afterwards."),
                update?T("WSL aktualisieren","Update WSL"):T("WSL installieren","Install WSL"));
            if(step==old)message.Text=T("Noch nicht bereit. Starte Windows neu und prüfe die Virtualisierung.","Still not ready. Restart Windows and check virtualization.");
            break;
        case Step.Restart:
            Page(1,T("Neustart erforderlich","Restart required"),T("Speichere deine Arbeit. Starte Windows neu und öffne danach diese Datei erneut. Die Prüfung erkennt, was bereits installiert ist.","Save your work. Restart Windows and open this file again. Setup will detect installed components."),again);
            break;
        case Step.Windows:
            Page(1,T("Windows-Update erforderlich","Windows update required"),T("Bitte aktualisiere Windows auf einem 64-Bit-PC und öffne diese Datei erneut.","Update Windows on a 64-bit PC and reopen this file."),again);
            break;
        case Step.Store:
            Page(1,T("App-Installer fehlt","App Installer is missing"),T("Mit dem App-Installer von Microsoft kann Windows Docker für dich installieren. Öffne den Store und wähle „Installieren“ oder „Aktualisieren“.","Microsoft App Installer lets Windows install Docker for you. Open the Store and select Install or Update."),T("Microsoft Store öffnen","Open Microsoft Store"));
            break;
        case Step.Check:
            Page(1,T("Zurück aus dem Store?","Back from the Store?"),T("Sobald der App-Installer eingerichtet ist, kannst du die Prüfung fortsetzen.","When App Installer is ready, resume the check."),again);
            break;
        case Step.Drive:
            Page(1,T("Laufwerk nicht verfügbar","Drive unavailable"),
                T("Windows konnte dort keine Testdatei schreiben und lesen oder der Zielordner existiert schon. Wähle eine beschreibbare interne NTFS-Festplatte oder den Docker-Standard.","Windows could not write and read a test file or the folder already exists. Select a writable internal NTFS drive or the Docker default."),again);
            break;
        case Step.Mismatch:
            Page(1,T("Speicherort nicht bestätigt","Location not confirmed"),
                T("Die Docker-Festplatte war am gewählten Ort nicht erkennbar. Prüfe den Speicherort in Docker Desktop. Crawl Foundry wurde nicht installiert.","The Docker disk could not be verified at the selected location. Check Docker Desktop settings. Crawl Foundry was not installed."),again);
            break;
        case Step.Docker:
            Page(1,T("Docker Desktop fehlt","Docker Desktop is missing"),
                T("Wähle bei Bedarf unten das Laufwerk für alle Docker-Daten. Windows lädt Docker Desktop. Prüfe die Lizenz im Docker-Fenster. Für Unternehmen können Kosten anfallen.","Choose a drive for all Docker data below. Windows downloads Docker Desktop. Review Docker’s terms in its window. Businesses may need a paid plan."),
                T("Docker Desktop installieren","Install Docker Desktop"));
            if(old==step) message.Text=T("Installation noch nicht abgeschlossen. Prüfe das Fenster von Windows.","Installation incomplete. Check the Windows installer window.");
            break;
        case Step.Start:
        case Step.Wait:
            Page(1,T("Docker Desktop starten","Start Docker Desktop"),T("Warte, bis Docker läuft. Bestätige bei der ersten Nutzung die Einrichtung im Docker-Fenster. Wähle Linux-Container.","Wait for Docker to start. Complete first-time setup in the Docker window. Use Linux containers."),
                step==Step.Start?T("Docker Desktop starten","Start Docker Desktop"):again);
            break;
        case Step.Install:
            if(extra) {
                Page(2,T("Weitere Installation","Additional installation"),
                    T("Du erhältst eine eigene Datenbank und ein neues lokales Konto. Deine bisherigen Installationen bleiben erhalten. Docker richtet den zusätzlichen Speicher auf diesem PC ein.",
                    "You get a separate database and a new local account. Your current installations stay in place. Docker creates additional storage on this PC."),
                    T("Getrennt installieren","Install separately"));
                message.Text=machine.Name+"   ·   "+machine.Address;
                break;
            }
            Page(2,T("Bereit zur Installation","Ready to install"),
                T("Docker läuft. Mit „Installieren“ erlaubst du dem Installer, Docker auf diesem PC zu steuern. Alle Docker-Projekte verwenden dieselbe Festplatte.","Docker is running. The installer will control Docker on this PC and create storage for you. All Docker projects share one disk."),
                T("Crawl Foundry installieren","Install Crawl Foundry"));
            message.Text=T("Speicherort: Docker Desktop → Volumes → crawlfoundry","Storage: Docker Desktop → Volumes → crawlfoundry");
            break;
        case Step.Port:
            Page(1,T("Adresse bereits belegt","Local address in use"),
                T("Die Adresse ist belegt. Wähle „Weitere Installation“ für eine freie Adresse. Die bestehende Anwendung läuft weiter.","This address is busy. Select Add installation for a free address. Your existing app keeps running."),again);
            break;
        case Step.Existing:
            Page(2,T("Vorhandene Daten gefunden","Existing data found"),
                T("Die Daten lassen sich keiner eindeutigen lokalen App zuordnen. Sie bleiben erhalten. Du kannst eine getrennte Installation anlegen oder Docker erneut prüfen.",
                "These files cannot be linked to a single local app. Your data stays in place. Add a separate installation or check Docker again."),again);
            break;
        case Step.Installed:
        case Step.Stopped:
            bool running=step==Step.Installed;
            Page(3,T("Installation auswählen","Choose an installation"),"",
                running?T("Im Browser öffnen","Open in browser"):T("Installation starten","Start installation"));
            stage.Text=T("Auf diesem Computer","On this computer");
            hint.Text=running?T("Du kannst die App direkt öffnen. Einen neuen Code brauchst du nur, wenn du dein erstes Konto noch einrichtest.",
                "Open the app directly. You only need a new code if you are still setting up the first account."):
                T("Starte die ausgewählte Installation mit ihren bisherigen Konten und Daten.","Start the selected installation with its existing accounts and data.");
            renew.Visible=running && machine.Selected!=null && machine.Selected.Version!=null;
            break;
        case Step.Updated:
        case Step.Interrupted:
            bool done=step==Step.Updated;
            Page(2,done?T("Update geprüft","Update checked"):T("Update unterbrochen","Update interrupted"),
                done?T("Prüfe die Dienste mit „status“. Lade offene Seiten neu.","Check services with “status”. Reload open pages."):
                T("Prüfe Speicherplatz und Dienste. Wiederhole das Update mit dieser Datei und demselben Namen.",
                  "Check free space and services. Repeat the update with this file and the same name."),again);
            message.Text=machine.Archive??"";
            break;
        case Step.StartFailed:
            Page(2,T("Start nicht möglich","Unable to start"),T("Prüfe, ob die lokale Adresse frei ist und die ursprüngliche Version in Docker vorhanden ist. Deine Daten bleiben erhalten.","Check whether the local address is available and the original version is present in Docker. Your data stays in place."),again);
            break;
        case Step.Closed:
            Page(3,T("Kein neuer Code verfügbar","No new code available"),
                T("Wenn du schon ein Konto angelegt hast, melde dich im Browser an. Andernfalls prüfe, ob Docker läuft, und öffne diesen Assistenten erneut.","If you already created an account, sign in through your browser. Otherwise check Docker and reopen this wizard."),
                T("Im Browser öffnen","Open in browser"));
            break;
        case Step.Ready:
            Page(3,T("Crawl Foundry ist bereit","Crawl Foundry is ready"),
                T("Gib diesen Code innerhalb von 15 Minuten im Browser ein. Behalte ihn für dich. Dein Konto legst du direkt auf diesem PC an.","Enter this private code in the browser within 15 minutes. Keep it to yourself. Your account is created on this PC.")+"\n"+machine.Address,T("Im Browser einrichten","Set up in browser"));
            copy.Text=T("Code kopieren","Copy code");
            code.Text=machine.Code;
            code.Visible=copy.Visible=true;
            break;
        case Step.Download:
            Page(2,T("Download unterbrochen","Download interrupted"),T("Prüfe deine Internetverbindung und den freien Speicherplatz in Docker Desktop. Danach kannst du den Download erneut starten.","Check your connection and free space in Docker Desktop. You can then restart the download."),again);
            break;
        default:
            Page(1,T("Einrichtung unterbrochen","Setup interrupted"),T("Prüfe die Internetverbindung, freien Speicher und den Status von Docker Desktop. Die nächste Prüfung schützt vorhandene Daten.","Check your connection, available disk space and Docker Desktop. Existing data is protected when checking again."),again);
            break;
        }
    }
}
