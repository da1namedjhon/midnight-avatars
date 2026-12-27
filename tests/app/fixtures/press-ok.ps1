# Waits for the window of server/app/folder-dialog.ps1, says how it stands, and presses its OK. For verify-folder-dialog.mjs.
Add-Type -TypeDefinition 'using System; using System.Text; using System.Runtime.InteropServices;
public static class Seen {
  delegate bool Each(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] static extern bool EnumWindows(Each each, IntPtr l);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] static extern int GetWindowLong(IntPtr h, int index);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder text, int size);
  [DllImport("user32.dll")] static extern bool PostMessage(IntPtr h, uint message, IntPtr w, IntPtr l);
  public static string PressOk(uint wanted) {
    string said = null;
    EnumWindows((h, l) => {
      uint pid; GetWindowThreadProcessId(h, out pid);
      var name = new StringBuilder(64); GetClassName(h, name, 64);
      if (pid == wanted && name.ToString() == "#32770" && IsWindowVisible(h)) {
        said = "visible=True top=" + ((GetWindowLong(h, -20) & 8) != 0);
        PostMessage(h, 0x111, (IntPtr)1, IntPtr.Zero);
      }
      return true;
    }, IntPtr.Zero);
    return said;
  }
}'
$end = (Get-Date).AddSeconds(15)
while ((Get-Date) -lt $end) {
  Start-Sleep -Milliseconds 1000
  $window = Get-CimInstance Win32_Process -Filter "Name='powershell.exe'" | Where-Object { $_.CommandLine -like '*folder-dialog.ps1*' }
  $said = if ($window) { [Seen]::PressOk($window.ProcessId) }
  if ($said) { $said; exit }
}
'not seen'
