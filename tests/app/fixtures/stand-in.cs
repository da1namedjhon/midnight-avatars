// Stands in for other programs in the checks, because those are to end programs that start others, and must never start the real
// ones. It is no Node program on purpose: Windows ends what Node has started together with it, and that would hide a fault.
//
//   stand-in.exe tree <depth> <file>      starts itself <depth> times, one from the other; each writes its process id into <file>
//   stand-in.exe loner <file>             starts itself through a program that ends at once, so that nobody knows whose it is
//   stand-in.exe window <file>            shows a small window in a corner, and starts itself once without one
//   stand-in.exe mixed <file>             does what Claude Code may do in a talk: opens `window <file>.shown` through a shell, as `start` does,
//                                         and starts `tree 2 <file>.hidden`; the ids of itself and of the shell are in <file>.hidden
//   whisper-server.exe -m <model> --host 127.0.0.1 --port <port> --request-path </secret> ...   answers like whisper.cpp's server: to
//                                         anybody, but 404 to every path that does not begin with the secret. It has a tree as well, whose
//                                         process ids are in <model>.pids; its arguments are in <model>.args
//
// Built with the compiler that comes with Windows, so in C# 5. Every one ends by itself after two minutes, or as soon as there is a file
// called as the one with its process id, with `.stop` behind that.
using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Net;
using System.Net.Sockets;
using System.Text;
using System.Threading;
using System.Windows.Forms;

internal static class StandIn
{
    private static readonly string Self = Process.GetCurrentProcess().MainModule.FileName;

    /// <summary>A window that does not take the keyboard from anybody, and is not in the task bar.</summary>
    private sealed class Small : Form
    {
        public Small()
        {
            Text = "check";
            StartPosition = FormStartPosition.Manual;
            Location = new Point(4, 4);
            Size = new Size(160, 60);
            ShowInTaskbar = false;
        }

        protected override bool ShowWithoutActivation { get { return true; } }
    }

    [STAThread]
    private static int Main(string[] args)
    {
        string stop = args[args.Length - 1] + ".stop";
        Thread end = new Thread(delegate()
        {
            for (int waited = 0; waited < 120000 && !File.Exists(stop); waited += 100) Thread.Sleep(100);
            Environment.Exit(3);
        });
        end.IsBackground = true;
        end.Start();
        if (args[0] == "tree")
        {
            Note(args[2]);
            int depth = int.Parse(args[1]);
            if (depth > 1) Start("tree " + (depth - 1) + " \"" + args[2] + "\"");
        }
        else if (args[0] == "window")
        {
            Small window = new Small();
            // Noted once the user can see it.
            window.Shown += delegate
            {
                Note(args[1]);
                Start("tree 1 \"" + args[1] + "\"");
            };
            Application.Run(window);
            return 0;
        }
        else if (args[0] == "mixed")
        {
            string hidden = args[1] + ".hidden";
            Note(hidden);
            string shell = Path.Combine(Environment.SystemDirectory, "cmd.exe");
            Note(hidden, Start(shell, "/d /s /c \"\"" + Self + "\" window \"" + args[1] + ".shown\"\""));
            Start("tree 2 \"" + hidden + "\"");
        }
        else if (args[0] == "loner")
        {
            Start("starter \"" + args[1] + "\"");
        }
        else if (args[0] == "starter")
        {
            Start("tree 1 \"" + args[1] + "\"");
            return 0;
        }
        else
        {
            return Whisper(args);
        }
        Thread.Sleep(Timeout.Infinite);
        return 0;
    }

    private static void Start(string arguments)
    {
        Start(Self, arguments);
    }

    private static int Start(string program, string arguments)
    {
        ProcessStartInfo info = new ProcessStartInfo(program, arguments);
        info.UseShellExecute = false;
        info.CreateNoWindow = true;
        return Process.Start(info).Id;
    }

    private static void Note(string file)
    {
        Note(file, Process.GetCurrentProcess().Id);
    }

    private static void Note(string file, int id)
    {
        for (int attempt = 0; attempt < 50; attempt++)
        {
            try
            {
                File.AppendAllText(file, id + "\n");
                return;
            }
            catch (IOException)
            {
                Thread.Sleep(20);
            }
        }
    }

    private static string After(string[] args, string name)
    {
        return args[Array.IndexOf(args, name) + 1];
    }

    private static int Whisper(string[] args)
    {
        string model = After(args, "-m");
        File.WriteAllLines(model + ".args", args);
        if (model.Contains("broken"))
        {
            Console.Error.WriteLine("this model cannot be read: " + String.Join(" ", args));
            return 7;
        }
        Note(model + ".pids");
        Start("tree 2 \"" + model + ".pids\"");
        // The model loads, and until then nobody is answered.
        Thread.Sleep(700);
        TcpListener listener = new TcpListener(IPAddress.Parse(After(args, "--host")), int.Parse(After(args, "--port")));
        listener.Start();
        while (true)
        {
            using (TcpClient client = listener.AcceptTcpClient()) Answer(client.GetStream(), After(args, "--request-path"));
        }
    }

    private static void Answer(NetworkStream stream, string secret)
    {
        // The head is read byte by byte, so that nothing of the body is lost.
        StringBuilder head = new StringBuilder();
        while (!head.ToString().EndsWith("\r\n\r\n"))
        {
            int one = stream.ReadByte();
            if (one < 0) return;
            head.Append((char)one);
        }
        long left = 0;
        bool isChunked = false;
        foreach (string line in head.ToString().Split('\n'))
        {
            string lower = line.Trim().ToLowerInvariant();
            if (lower.StartsWith("content-length:")) left = long.Parse(lower.Substring(15));
            if (lower.StartsWith("transfer-encoding:")) isChunked = lower.Contains("chunked");
        }
        byte[] buffer = new byte[65536];
        if (isChunked)
        {
            StringBuilder tail = new StringBuilder();
            while (!tail.ToString().EndsWith("0\r\n\r\n"))
            {
                int got = stream.Read(buffer, 0, buffer.Length);
                if (got <= 0) return;
                tail.Append(Encoding.GetEncoding(28591).GetString(buffer, 0, got));
                if (tail.Length > 64) tail.Remove(0, tail.Length - 64);
            }
        }
        while (left > 0)
        {
            int got = stream.Read(buffer, 0, (int)Math.Min(left, buffer.Length));
            if (got <= 0) return;
            left -= got;
        }
        string asked = head.ToString().Substring(0, head.ToString().LastIndexOf(" HTTP/", head.ToString().IndexOf('\r')));
        string text = asked == "POST " + secret + "/inference" ? "{\"text\":\" the stand-in has heard you\"}"
            : asked == "POST " + secret + "/load" ? "Load was successful!"
            : asked == "GET " + secret + "/" ? "<html></html>" : null;
        byte[] answer = Encoding.UTF8.GetBytes(text ?? "File Not Found (" + asked.Substring(asked.IndexOf(' ') + 1) + ")");
        byte[] start = Encoding.ASCII.GetBytes("HTTP/1.1 " + (text == null ? "404 Not Found" : "200 OK") + "\r\nAccess-Control-Allow-Origin: *\r\nContent-Type: application/json\r\nConnection: close\r\nContent-Length: " + answer.Length + "\r\n\r\n");
        stream.Write(start, 0, start.Length);
        stream.Write(answer, 0, answer.Length);
    }
}
