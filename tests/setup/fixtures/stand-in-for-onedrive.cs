// Stands in for OneDrive in the checks of the start script: it makes a folder one whose files a cloud keeps, with the part of Windows that OneDrive
// uses for it (the Cloud Files API). So its files and folders look to every program as those of OneDrive do.
//
//   keep <folder> [<name of a file>...]    from now on a cloud keeps it. The named files are only there, and since nothing runs that would fetch
//                                          them, reading them fails as it does when OneDrive does not run
//   leave <folder>                         it is an ordinary folder again; has to be called at the end
//
// Built with the compiler that comes with Windows, so in C# 5.
using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;

internal static class StandInForOneDrive
{
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct Registration
    {
        public uint Size;
        public string Name, Version;
        public IntPtr Root;
        public uint RootLength;
        public IntPtr File;
        public uint FileLength;
        public Guid Id;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct Policies
    {
        public uint Size;
        public ushort Hydration, HydrationMore, Population, PopulationMore;
        public uint InSync, HardLink, Management;
    }

    [DllImport("cldapi.dll", CharSet = CharSet.Unicode, PreserveSig = false)]
    private static extern void CfRegisterSyncRoot(string path, ref Registration registration, ref Policies policies, uint flags);
    [DllImport("cldapi.dll", CharSet = CharSet.Unicode, PreserveSig = false)]
    private static extern void CfUnregisterSyncRoot(string path);
    [DllImport("cldapi.dll", CharSet = CharSet.Unicode, PreserveSig = false)]
    private static extern void CfOpenFileWithOplock(string path, uint flags, out IntPtr handle);
    [DllImport("cldapi.dll")]
    private static extern void CfCloseHandle(IntPtr handle);
    [DllImport("cldapi.dll", PreserveSig = false)]
    private static extern void CfConvertToPlaceholder(IntPtr handle, byte[] identity, uint length, uint flags, IntPtr usn, IntPtr overlapped);

    private static int Main(string[] args)
    {
        string folder = args[1];
        // Only in a folder of a check.
        if (!Path.GetFullPath(folder).Contains(@"\avatars-check-")) return 2;
        if (args[0] == "leave")
        {
            CfUnregisterSyncRoot(folder);
            return 0;
        }
        var registration = new Registration { Name = "midnight-avatars-check", Version = "1", Id = new Guid("5b0e1d0e-6c1a-4f0a-9c53-0d6f5a4b7c11") };
        registration.Size = (uint)Marshal.SizeOf(registration);
        // A file is fetched as a whole, and every folder is known as a whole.
        var policies = new Policies { Hydration = 2, Population = 3 };
        policies.Size = (uint)Marshal.SizeOf(policies);
        // 2: nothing is to be asked for the names in it. 4: it is as the cloud has it.
        CfRegisterSyncRoot(folder, ref registration, ref policies, 2 | 4);
        foreach (string path in Inside(folder))
        {
            IntPtr handle;
            // 1: nobody else has it open. 2: to write.
            CfOpenFileWithOplock(path, 1 | 2, out handle);
            // 1: it is as the cloud has it. 2: its content goes from here.
            try { CfConvertToPlaceholder(handle, new byte[] { 1 }, 1, args.Skip(2).Contains(Path.GetFileName(path)) ? 1u | 2u : 1u, IntPtr.Zero, IntPtr.Zero); }
            finally { CfCloseHandle(handle); }
        }
        return 0;
    }

    /// <summary>Everything in a folder, without links and what they lead to.</summary>
    private static IEnumerable<string> Inside(string folder)
    {
        foreach (string path in Directory.GetFileSystemEntries(folder))
        {
            FileAttributes attributes = File.GetAttributes(path);
            if ((attributes & FileAttributes.ReparsePoint) != 0) continue;
            if ((attributes & FileAttributes.Directory) != 0) foreach (string deeper in Inside(path)) yield return deeper;
            yield return path;
        }
    }
}
