# A picture of a program's window, for CI (D-335): waits for a visible top-level window of a process
# whose program path matches -Like (and, if given, whose title contains -Title), and saves it as a PNG.
# PrintWindow draws the window itself, so nothing else on the screen gets into the picture.
param([Parameter(Mandatory)][string]$Like, [Parameter(Mandatory)][string]$Out, [string]$Title = "", [int]$Seconds = 60)
if (-not ("WinPic" -as [type])) { Add-Type -ReferencedAssemblies System.Drawing -TypeDefinition @"
using System; using System.Collections.Generic; using System.Drawing; using System.Runtime.InteropServices; using System.Text;
public static class WinPic {
  delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc f, IntPtr l);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] static extern bool PrintWindow(IntPtr h, IntPtr dc, uint flags);
  [DllImport("user32.dll")] static extern bool SetProcessDPIAware();
  public struct RECT { public int Left, Top, Right, Bottom; }
  public static IntPtr Find(int[] pids, string title) {
    IntPtr found = IntPtr.Zero;
    EnumWindows((h, l) => {
      uint pid; GetWindowThreadProcessId(h, out pid);
      if (Array.IndexOf(pids, (int)pid) < 0 || !IsWindowVisible(h)) return true;
      var s = new StringBuilder(256); GetWindowText(h, s, 256);
      if (s.Length == 0 || (title.Length > 0 && s.ToString().IndexOf(title, StringComparison.OrdinalIgnoreCase) < 0)) return true;
      found = h; return false;
    }, IntPtr.Zero);
    return found;
  }
  public static bool Save(IntPtr h, string file) {
    SetProcessDPIAware();
    RECT r; if (!GetWindowRect(h, out r)) return false;
    int w = r.Right - r.Left, ht = r.Bottom - r.Top; if (w <= 0 || ht <= 0) return false;
    using (var b = new Bitmap(w, ht)) {
      using (var g = Graphics.FromImage(b)) { var dc = g.GetHdc(); var ok = PrintWindow(h, dc, 2); g.ReleaseHdc(dc); if (!ok) return false; }
      b.Save(file, System.Drawing.Imaging.ImageFormat.Png);
    }
    return true;
  }
}
"@ }
for ($i = 0; $i -lt $Seconds * 2; $i++) {
  $pids = @(Get-Process | Where-Object { $_.Path -like $Like } | ForEach-Object { $_.Id })
  if ($pids.Count) {
    $h = [WinPic]::Find([int[]]$pids, $Title)
    if ($h -ne [IntPtr]::Zero) {
      Start-Sleep -Milliseconds 800   # let it finish drawing
      if ([WinPic]::Save($h, $Out)) { Write-Host "picture: $Out"; exit 0 }
    }
  }
  Start-Sleep -Milliseconds 500
}
throw "no window of $Like$(if ($Title) { " titled *$Title*" }) showed within $Seconds seconds"
