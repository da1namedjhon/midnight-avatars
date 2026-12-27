// A real Windows program that stands in for claude.exe in the checks. It passes its command line on, untouched, to a script
// that Node runs, with the same input, output and terminal, and ends as that does. The file claude.txt beside it says what to start, in
// two lines: Node, and the script.
using System;
using System.Diagnostics;
using System.IO;

static class StandIn
{
    static int Main()
    {
        string line = Environment.CommandLine;
        int at = 0;
        bool isQuoted = false;
        while (at < line.Length && (isQuoted || line[at] != ' '))
        {
            if (line[at] == '"') isQuoted = !isQuoted;
            at++;
        }
        string[] start = File.ReadAllLines(Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "claude.txt"));
        var info = new ProcessStartInfo(start[0], "\"" + start[1] + "\" " + line.Substring(at).TrimStart());
        info.UseShellExecute = false;
        using (var script = Process.Start(info))
        {
            script.WaitForExit();
            return script.ExitCode;
        }
    }
}
