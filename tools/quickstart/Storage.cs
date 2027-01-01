using System;
using System.IO;
using System.Collections.Generic;
using System.Text.RegularExpressions;
using System.Web.Script.Serialization;

// A Desktop database volume is inside the Linux disk, not beside the setup file.
// Never move, mount, unlock or write an existing Docker disk.
static class Storage {
    internal const string Leaf="CrawlFoundry-Docker";
    internal static string Target(string drive) {
        if(drive==null) return null;
        if(!Regex.IsMatch(drive,@"\A[A-Z]:\\\z")) throw new ArgumentException();
        return Path.Combine(drive,Leaf);
    }

    internal static bool Usable(DriveInfo d) {
        try {
            return d.DriveType==DriveType.Fixed && d.IsReady &&
                d.DriveFormat=="NTFS" && d.AvailableFreeSpace>0;
        } catch(IOException) { return false; }
        catch(UnauthorizedAccessException) { return false; }
    }

    internal static string Label(DriveInfo d,bool de) {
        return d.Name+"   ·   "+(d.AvailableFreeSpace/1073741824d).ToString("0.#")+
            (de?" GiB frei":" GiB free");
    }

    internal static string DockerArgs(string drive) {
        var path=Target(drive);
        return "install --id Docker.DockerDesktop --exact --source winget --interactive --override \"install --user"+
            (path==null?"":" --wsl-default-data-root="+path)+"\" --no-upgrade";
    }

    // Only on explicit installation. A unique temporary file tests write and
    // read access under the same Windows account that runs the installer.
    internal static bool CheckNewDrive(string drive) {
        if(drive==null) return true;
        try {
            var directory=Target(drive);
            if(!Usable(new DriveInfo(drive)) || Directory.Exists(directory) || File.Exists(directory)) return false;
            using(var file=new FileStream(Path.Combine(drive,Path.GetRandomFileName()),
                FileMode.CreateNew,FileAccess.ReadWrite,FileShare.None,4096,FileOptions.DeleteOnClose)) {
                file.WriteByte(42);
                file.Flush(true);
                file.Position=0;
                return file.ReadByte()==42;
            }
        } catch(IOException) { return false; }
        catch(UnauthorizedAccessException) { return false; }
    }

    internal static string FindDisk(string folder) {
        if(String.IsNullOrEmpty(folder) || !Regex.IsMatch(folder,@"\A[A-Za-z]:\\")) return null;
        if(new DriveInfo(folder).DriveType!=DriveType.Fixed) return null;
        foreach(var file in new[]{@"disk\docker_data.vhdx","docker_data.vhdx",@"data\ext4.vhdx"}) {
            string path=Path.Combine(folder,file);
            if(File.Exists(path)) return path;
        }
        return null;
    }

    internal static string CurrentDisk() {
        try {
            var config=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData),"Docker");
            foreach(string name in new[]{"settings-store.json","settings.json"}) {
                var file=Path.Combine(config,name);
                if(!File.Exists(file)) continue;
                var data=new JavaScriptSerializer().Deserialize<Dictionary<string,object>>(File.ReadAllText(file));
                foreach(var entry in data) {
                    if(String.Equals(entry.Key,"dataFolder",StringComparison.OrdinalIgnoreCase) &&
                        !String.IsNullOrWhiteSpace(entry.Value as string))
                        return FindDisk((string)entry.Value);
                }
                break;
            }
            return FindDisk(Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),@"Docker\wsl"));
        } catch(Exception) { return null; }
    }

    internal static bool Matches(string drive,string disk) {
        return drive==null || (disk!=null && disk.StartsWith(Target(drive)+@"\",StringComparison.OrdinalIgnoreCase));
    }
}
