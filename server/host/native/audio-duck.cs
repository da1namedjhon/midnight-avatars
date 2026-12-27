// The volume of single programs, for turning them down while the voice speaks:
// enumerate the default render endpoint's audio sessions, and set one session's
// master volume without touching the system mixer. Windows exposes this only
// through Core Audio COM and has no command for it, so the interop is declared by
// hand here and driven by argv from `../audio-duck.ts`.
//
// Built with the compiler that comes with Windows, which is .NET Framework 4.0 / C# 5:
//   C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe /nologo /out:audio-duck.exe audio-duck.cs
// so nothing here may use string interpolation, ?., expression-bodied members
// or nameof.
//
//   audio-duck.exe list             -> [{"pid":1234,"name":"player.exe","volume":1.0,"muted":false,"active":true}]
//   audio-duck.exe set 1234=0.15 …  -> {"1234":true,"5678":false}
//
// Exit codes: 0 ok, 1 Core Audio failed, 2 bad usage.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.Runtime.InteropServices;
using System.Text;

namespace AudioDuck
{
    // --- Core Audio COM, declared by hand ---
    //
    // Every method carries [PreserveSig] and returns the raw HRESULT, so the
    // marshaler never rewrites a signature into an exception-throwing one and
    // a failed call is a value this tool decides about. Methods that are never
    // called are still declared, in vtable order, because a missing slot
    // shifts every method after it onto the wrong function pointer.

    [ComImport, Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    internal interface IMMDeviceEnumerator
    {
        [PreserveSig] int EnumAudioEndpoints(int dataFlow, int stateMask, out IntPtr devices);
        [PreserveSig] int GetDefaultAudioEndpoint(int dataFlow, int role, [MarshalAs(UnmanagedType.Interface)] out IMMDevice device);
    }

    [ComImport, Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    internal interface IMMDevice
    {
        [PreserveSig] int Activate(ref Guid iid, int clsCtx, IntPtr activationParams, [MarshalAs(UnmanagedType.IUnknown)] out object iface);
    }

    [ComImport, Guid("77AA99A0-1BD6-484F-8BC7-2C654C9A9B6F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    internal interface IAudioSessionManager2
    {
        [PreserveSig] int GetAudioSessionControl(IntPtr sessionGuid, int streamFlags, out IntPtr sessionControl);
        [PreserveSig] int GetSimpleAudioVolume(IntPtr sessionGuid, int streamFlags, out IntPtr audioVolume);
        [PreserveSig] int GetSessionEnumerator([MarshalAs(UnmanagedType.Interface)] out IAudioSessionEnumerator sessions);
    }

    [ComImport, Guid("E2F5BB11-0570-40CA-ACDD-3AA01277DEE8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    internal interface IAudioSessionEnumerator
    {
        [PreserveSig] int GetCount(out int sessionCount);
        [PreserveSig] int GetSession(int index, [MarshalAs(UnmanagedType.Interface)] out IAudioSessionControl session);
    }

    [ComImport, Guid("F4B1A599-7266-4319-A8CA-E70ACB11E8CD"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    internal interface IAudioSessionControl
    {
        [PreserveSig] int GetState(out int state);
    }

    [ComImport, Guid("BFB7FF88-7239-4FC9-8FA2-07C950BE9C6D"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    internal interface IAudioSessionControl2
    {
        [PreserveSig] int GetState(out int state);
        [PreserveSig] int GetDisplayName(out IntPtr name);
        [PreserveSig] int SetDisplayName(IntPtr name, IntPtr eventContext);
        [PreserveSig] int GetIconPath(out IntPtr path);
        [PreserveSig] int SetIconPath(IntPtr path, IntPtr eventContext);
        [PreserveSig] int GetGroupingParam(out Guid groupingParam);
        [PreserveSig] int SetGroupingParam(ref Guid groupingParam, IntPtr eventContext);
        [PreserveSig] int RegisterAudioSessionNotification(IntPtr notifications);
        [PreserveSig] int UnregisterAudioSessionNotification(IntPtr notifications);
        [PreserveSig] int GetSessionIdentifier(out IntPtr id);
        [PreserveSig] int GetSessionInstanceIdentifier(out IntPtr id);
        [PreserveSig] int GetProcessId(out uint processId);
        [PreserveSig] int IsSystemSoundsSession();
        [PreserveSig] int SetDuckingPreference(bool optOut);
    }

    [ComImport, Guid("87CE5498-68D6-44E5-9215-6DA47EF883D8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    internal interface ISimpleAudioVolume
    {
        [PreserveSig] int SetMasterVolume(float level, ref Guid eventContext);
        [PreserveSig] int GetMasterVolume(out float level);
        [PreserveSig] int SetMute(int mute, ref Guid eventContext);
        // BOOL is four bytes; `out bool` would marshal as a two-byte
        // VARIANT_BOOL here and read the wrong half of the word.
        [PreserveSig] int GetMute(out int mute);
    }

    /// One live audio session on the default render endpoint.
    internal sealed class Session
    {
        internal int Pid;
        internal string Name;
        internal float Volume;
        internal bool Muted;
        internal bool Active;
    }

    internal static class Program
    {
        private const int ERender = 0;
        private const int EMultimedia = 1;
        private const int ClsCtxInprocServer = 1;
        private const int AudioSessionStateActive = 1;

        private static readonly Guid ClsidMMDeviceEnumerator = new Guid("BCDE0395-E52F-467C-8E3D-C4579291692E");
        private static readonly Guid IidAudioSessionManager2 = new Guid("77AA99A0-1BD6-484F-8BC7-2C654C9A9B6F");

        /// STA because this process does nothing but one short burst of COM
        /// calls and returns; there is no message loop to starve.
        [STAThread]
        internal static int Main(string[] args)
        {
            if (args.Length == 0) return Usage();
            string verb = args[0];
            if (verb == "list" && args.Length == 1)
            {
                return Run(ListJson);
            }
            if (verb == "set" && args.Length > 1)
            {
                List<int> order = new List<int>();
                Dictionary<int, float> levels = new Dictionary<int, float>();
                for (int i = 1; i < args.Length; i++)
                {
                    int pid;
                    float level;
                    if (!ParseAssignment(args[i], out pid, out level)) return Usage();
                    if (!levels.ContainsKey(pid)) order.Add(pid);
                    levels[pid] = level;
                }
                return Run(delegate { return SetJson(order, levels); });
            }
            return Usage();
        }

        /// Run one verb, turning any COM or interop failure into stderr + exit 1.
        private static int Run(Func<string> body)
        {
            try
            {
                Console.Out.WriteLine(body());
                return 0;
            }
            catch (Exception error)
            {
                Console.Error.WriteLine("audio-duck: " + error.Message);
                return 1;
            }
        }

        private static int Usage()
        {
            Console.Error.WriteLine("usage: audio-duck.exe list");
            Console.Error.WriteLine("       audio-duck.exe set <pid>=<0..1> [<pid>=<0..1> ...]");
            return 2;
        }

        /// Parse one `1234=0.15` argument; the level is clamped into 0..1.
        private static bool ParseAssignment(string arg, out int pid, out float level)
        {
            pid = 0;
            level = 0f;
            int split = arg.IndexOf('=');
            if (split <= 0 || split == arg.Length - 1) return false;
            if (!int.TryParse(arg.Substring(0, split), NumberStyles.Integer, CultureInfo.InvariantCulture, out pid)) return false;
            if (!float.TryParse(arg.Substring(split + 1), NumberStyles.Float, CultureInfo.InvariantCulture, out level)) return false;
            if (pid < 0) return false;
            if (level < 0f) level = 0f;
            if (level > 1f) level = 1f;
            return true;
        }

        /// The endpoint, its session manager and the enumerator, held together
        /// so no link in the chain is collected while the loop still walks it.
        private sealed class Endpoint
        {
            internal IMMDevice Device;
            internal IAudioSessionManager2 Manager;
            internal IAudioSessionEnumerator Sessions;
        }

        private static Endpoint OpenEndpoint()
        {
            Type type = Type.GetTypeFromCLSID(ClsidMMDeviceEnumerator);
            if (type == null) throw new InvalidOperationException("MMDeviceEnumerator is not registered on this machine");
            IMMDeviceEnumerator enumerator = (IMMDeviceEnumerator)Activator.CreateInstance(type);
            Endpoint endpoint = new Endpoint();
            Check(enumerator.GetDefaultAudioEndpoint(ERender, EMultimedia, out endpoint.Device), "GetDefaultAudioEndpoint");
            Guid iid = IidAudioSessionManager2;
            object manager;
            Check(endpoint.Device.Activate(ref iid, ClsCtxInprocServer, IntPtr.Zero, out manager), "IMMDevice.Activate(IAudioSessionManager2)");
            endpoint.Manager = (IAudioSessionManager2)manager;
            Check(endpoint.Manager.GetSessionEnumerator(out endpoint.Sessions), "GetSessionEnumerator");
            return endpoint;
        }

        private static void Check(int hr, string what)
        {
            if (hr < 0)
            {
                throw new InvalidOperationException(what + " failed, HRESULT 0x" + hr.ToString("X8", CultureInfo.InvariantCulture));
            }
        }

        /// Every session on the default render endpoint, system sounds (pid 0)
        /// dropped. A session whose control cannot be read at all is skipped
        /// rather than failing the whole enumeration: sessions come and go
        /// while this loop runs.
        private static List<Session> Enumerate()
        {
            Endpoint endpoint = OpenEndpoint();
            int count;
            Check(endpoint.Sessions.GetCount(out count), "IAudioSessionEnumerator.GetCount");
            Dictionary<int, string> names = new Dictionary<int, string>();
            List<Session> found = new List<Session>();
            for (int i = 0; i < count; i++)
            {
                IAudioSessionControl control;
                if (endpoint.Sessions.GetSession(i, out control) < 0 || control == null) continue;
                IAudioSessionControl2 control2 = control as IAudioSessionControl2;
                if (control2 == null) continue;
                uint rawPid;
                // GetProcessId answers S_FALSE (a success code) for a session
                // spanning several processes, so only a negative HRESULT is a
                // failure here.
                if (control2.GetProcessId(out rawPid) < 0) continue;
                int pid = (int)rawPid;
                if (pid == 0) continue;
                int state;
                if (control.GetState(out state) < 0) state = 0;
                float volume = 0f;
                int muted = 0;
                ISimpleAudioVolume simple = control as ISimpleAudioVolume;
                if (simple != null)
                {
                    if (simple.GetMasterVolume(out volume) < 0) volume = 0f;
                    if (simple.GetMute(out muted) < 0) muted = 0;
                }
                Session session = new Session();
                session.Pid = pid;
                session.Name = ProcessName(names, pid);
                session.Volume = volume;
                session.Muted = muted != 0;
                session.Active = state == AudioSessionStateActive;
                found.Add(session);
            }
            GC.KeepAlive(endpoint);
            return found;
        }

        /// The owning process's image name, or "?" once it has exited.
        private static string ProcessName(Dictionary<int, string> cache, int pid)
        {
            string name;
            if (cache.TryGetValue(pid, out name)) return name;
            try
            {
                name = Process.GetProcessById(pid).ProcessName + ".exe";
            }
            catch (Exception)
            {
                name = "?";
            }
            cache[pid] = name;
            return name;
        }

        private static string ListJson()
        {
            List<Session> sessions = Enumerate();
            StringBuilder json = new StringBuilder("[");
            for (int i = 0; i < sessions.Count; i++)
            {
                Session session = sessions[i];
                if (i > 0) json.Append(',');
                json.Append("{\"pid\":").Append(session.Pid.ToString(CultureInfo.InvariantCulture));
                json.Append(",\"name\":").Append(JsonString(session.Name));
                json.Append(",\"volume\":").Append(JsonNumber(session.Volume));
                json.Append(",\"muted\":").Append(session.Muted ? "true" : "false");
                json.Append(",\"active\":").Append(session.Active ? "true" : "false");
                json.Append('}');
            }
            return json.Append(']').ToString();
        }

        /// Apply every requested level, then report one flag per requested pid.
        /// A pid can own several sessions (a browser with two tabs playing);
        /// all of them are set and one success is enough to report true.
        private static string SetJson(List<int> order, Dictionary<int, float> levels)
        {
            Endpoint endpoint = OpenEndpoint();
            int count;
            Check(endpoint.Sessions.GetCount(out count), "IAudioSessionEnumerator.GetCount");
            Guid eventContext = Guid.Empty;
            Dictionary<int, bool> applied = new Dictionary<int, bool>();
            for (int i = 0; i < count; i++)
            {
                IAudioSessionControl control;
                if (endpoint.Sessions.GetSession(i, out control) < 0 || control == null) continue;
                IAudioSessionControl2 control2 = control as IAudioSessionControl2;
                if (control2 == null) continue;
                uint rawPid;
                if (control2.GetProcessId(out rawPid) < 0) continue;
                int pid = (int)rawPid;
                float level;
                if (pid == 0 || !levels.TryGetValue(pid, out level)) continue;
                ISimpleAudioVolume simple = control as ISimpleAudioVolume;
                if (simple == null) continue;
                if (simple.SetMasterVolume(level, ref eventContext) >= 0) applied[pid] = true;
            }
            GC.KeepAlive(endpoint);
            StringBuilder json = new StringBuilder("{");
            for (int i = 0; i < order.Count; i++)
            {
                int pid = order[i];
                if (i > 0) json.Append(',');
                json.Append(JsonString(pid.ToString(CultureInfo.InvariantCulture))).Append(':');
                json.Append(applied.ContainsKey(pid) ? "true" : "false");
            }
            return json.Append('}').ToString();
        }

        /// Always four decimals so the host can round-trip a volume it read
        /// here straight back into `set`, and always invariant so a German
        /// locale does not emit `0,15`.
        private static string JsonNumber(float value)
        {
            return value.ToString("0.0###", CultureInfo.InvariantCulture);
        }

        /// A JSON string literal escaped down to plain ASCII, so the console
        /// code page can never mangle a process name on the way out.
        private static string JsonString(string value)
        {
            StringBuilder json = new StringBuilder("\"");
            foreach (char c in value)
            {
                if (c == '"') json.Append("\\\"");
                else if (c == '\\') json.Append("\\\\");
                else if (c >= ' ' && c <= '~') json.Append(c);
                else json.Append("\\u").Append(((int)c).ToString("x4", CultureInfo.InvariantCulture));
            }
            return json.Append('"').ToString();
        }
    }
}
