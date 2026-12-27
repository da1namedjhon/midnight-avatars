// Stands in for wsl.exe in the checks of removing, which must never start the real one. What Windows notes of WSL is in a key of the registry
// that these checks make for themselves. It is never written to the drive, and is gone at the latest when the user signs out.
//
//   --terminate <name>, --unregister <name>    as the real one does it, as far as the script uses it; every other call fails
//   put <id> <name> <folder>                   notes a Linux
//   version <text>                             notes the version of WSL; an empty one takes the note away
//   list                                       prints every Linux that is noted: id, name and folder
//   account <name> <folder>                    notes an account of OneDrive with the folder that it keeps, which has nothing to do with WSL
//   clear <key>                                deletes such a key
//
// The variable STAND_IN_FOR_WSL names a file: its first line is the key, and each line after it is something that goes in another way. What it was
// called with is added to <file>.calls. Built with the compiler that comes with Windows, so in C# 5.
using System;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using Microsoft.Win32;

internal static class StandInForWsl
{
    private const string Prefix = @"Software\midnight-avatars-check-";
    private static readonly string Self = Environment.GetEnvironmentVariable("STAND_IN_FOR_WSL");
    private static string[] how = new string[0];

    [DllImport("kernel32.dll")]
    private static extern uint GetConsoleProcessList(uint[] ids, uint count);

    private static int Main(string[] args)
    {
        Console.OutputEncoding = new UTF8Encoding(false);
        if (args[0] == "clear")
        {
            if (!args[1].StartsWith(Prefix, StringComparison.Ordinal)) return 2;
            Registry.CurrentUser.DeleteSubKeyTree(args[1], false);
            return 0;
        }
        string[] lines = File.ReadAllLines(Self);
        if (!lines[0].StartsWith(Prefix, StringComparison.Ordinal)) return 2;
        how = lines.Skip(1).ToArray();
        string linuxes = lines[0] + @"\Lxss", package = lines[0] + @"\MSI";
        switch (args[0])
        {
            case "put":
                using (RegistryKey key = Make(linuxes + @"\" + args[1]))
                {
                    key.SetValue("DistributionName", args[2]);
                    key.SetValue("BasePath", args[3]);
                }
                return 0;
            case "version":
                using (RegistryKey key = Make(package))
                {
                    if (args[1] == "") key.DeleteValue("Version", false);
                    else key.SetValue("Version", args[1]);
                }
                return 0;
            case "account":
                using (RegistryKey key = Make(lines[0] + @"\OneDrive\" + args[1])) key.SetValue("UserFolder", args[2]);
                return 0;
            case "list":
                using (RegistryKey all = Make(linuxes))
                {
                    foreach (string id in all.GetSubKeyNames())
                        using (RegistryKey one = all.OpenSubKey(id)) {
                            Console.WriteLine("{0}\t{1}\t{2}", id, one.GetValue("DistributionName"), one.GetValue("BasePath"));
                        }
                }
                return 0;
        }
        File.AppendAllText(Self + ".calls", string.Join(" ", args) + Surroundings() + "\n");
        if (args.Length != 2 || (args[0] != "--terminate" && args[0] != "--unregister")) return Fail("E_INVALIDARG");
        string what = args[0].Substring(2);
        At(what + " before");
        string found = Find(linuxes, args[1]);
        if (found == null) return Fail("WSL_E_DISTRO_NOT_FOUND");
        string fault = how.Where(line => line.StartsWith(what + " fails with ")).Select(line => line.Split(' ').Last()).FirstOrDefault();
        if (fault != null) return Fail(fault);
        if (what == "unregister" && !how.Contains("unregister only says so")) Unregister(linuxes, found);
        At(what + " after");
        return 0;
    }

    private static RegistryKey Make(string path)
    {
        return Registry.CurrentUser.CreateSubKey(path, RegistryKeyPermissionCheck.ReadWriteSubTree, RegistryOptions.Volatile);
    }

    private static string Find(string linuxes, string name)
    {
        using (RegistryKey all = Make(linuxes))
        {
            foreach (string id in all.GetSubKeyNames())
                using (RegistryKey one = all.OpenSubKey(id))
                    if (string.Equals((string)one.GetValue("DistributionName"), name, StringComparison.OrdinalIgnoreCase)) return id;
        }
        return null;
    }

    /// <summary>The disk, the note of it, and the folder when that is empty. A disk that cannot be deleted is not spoken of.</summary>
    private static void Unregister(string linuxes, string id)
    {
        using (RegistryKey all = Make(linuxes))
        {
            string folder;
            using (RegistryKey one = all.OpenSubKey(id)) folder = ((string)one.GetValue("BasePath")).Replace(@"\\?\", "");
            Action disk = () => { if (!how.Contains("the disk stays") && Directory.Exists(folder)) File.Delete(Path.Combine(folder, "ext4.vhdx")); };
            Action note = () => all.DeleteSubKeyTree(id);
            // Which of the two comes first is not known.
            Action[] both = how.Contains("the disk comes last") ? new[] { note, disk } : new[] { disk, note };
            both[0]();
            At("unregister middle");
            both[1]();
            if (Directory.Exists(folder) && !Directory.EnumerateFileSystemEntries(folder).Any()) Directory.Delete(folder);
        }
    }

    /// <summary>Stay at a point of a call until somebody ends this, when the file says so.</summary>
    private static void At(string point)
    {
        if (!how.Contains("stays at " + point)) return;
        File.WriteAllText(Self + ".at", point);
        Thread.Sleep(60000);
    }

    /// <summary>How it was started: whether there is something to read, a console that it shares with nobody, and the wish for UTF-8.</summary>
    private static string Surroundings()
    {
        var reader = new Thread(() => { Console.In.Read(); });
        reader.IsBackground = true;
        reader.Start();
        bool hasEnded = reader.Join(2000);
        return string.Format(", {0}, {1}, {2}", hasEnded ? "nothing to read" : "waits for a key",
            GetConsoleProcessList(new uint[8], 8) == 1 ? "alone" : "in the window of another",
            Environment.GetEnvironmentVariable("WSL_UTF8") == "1" ? "UTF-8" : "UTF-16");
    }

    /// <summary>End as the real one does: with -1, words in the language of the user, and a code that is the same in every one.</summary>
    private static int Fail(string code)
    {
        bool isOld = how.Contains("speaks UTF-16");
        Encoding letters = isOld ? Encoding.Unicode : new UTF8Encoding(false);
        byte[] text = letters.GetBytes("Das hat nicht geklappt.\r\nFehlercode: Wsl/Service/" + code + "\r\n");
        using (Stream output = Console.OpenStandardOutput()) output.Write(text, 0, text.Length);
        return -1;
    }
}
