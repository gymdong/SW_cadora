# layout-e2e.mjs 도우미: Cadora 창에 Windows 입력 메시지를 직접 보낸다(PostMessage).
# CDP로 보낸 키는 브라우저 단축키 처리(Electron before-input-event)를 건너뛰므로, F11처럼 main이 가로채는 키는 이 방법으로 시험한다.
# 사용자의 마우스·키보드 포커스(전경 창)는 바꾸지 않는다. Ctrl 같은 조합키는 실제 키보드 상태를 읽으므로 여기서는 보내지 않는다.
param(
  [Parameter(Mandatory = $true)][int]$ProcessId,
  [int]$ClickX = -1,
  [int]$ClickY = -1,
  [int]$VKey = 0,
  [int]$Scan = 0,
  [int]$SysKey = 0,
  [switch]$Activate,
  [switch]$Deactivate,
  [string]$Shot = ''
)
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
using System.Text;
public static class CadoraPost {
  public delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc cb, IntPtr l);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int L, T, R, B; }
  [DllImport("user32.dll")] public static extern bool GetClientRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr h, uint m, IntPtr w, IntPtr l);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr h, IntPtr hdc, uint flags);
  public static IntPtr Find(uint want) {
    IntPtr best = IntPtr.Zero; long bestArea = 0;
    EnumWindows((h, l) => {
      uint pid; GetWindowThreadProcessId(h, out pid);
      if (pid != want || !IsWindowVisible(h)) return true;
      var sb = new StringBuilder(64); GetClassName(h, sb, 64);
      if (sb.ToString() != "Chrome_WidgetWin_1") return true;
      RECT r; GetClientRect(h, out r); long a = (long)(r.R - r.L) * (r.B - r.T);
      if (a > bestArea) { bestArea = a; best = h; }
      return true;
    }, IntPtr.Zero);
    return best;
  }
}
"@
$h = [CadoraPost]::Find([uint32]$ProcessId)
if ($h -eq [IntPtr]::Zero) { Write-Output 'NO_WINDOW'; exit 2 }
function MakeLParam([int]$x, [int]$y) { [IntPtr](($y -shl 16) -bor ($x -band 0xffff)) }
if ($Activate) { [void][CadoraPost]::PostMessage($h, 0x0006, [IntPtr]1, [IntPtr]::Zero) }   # WM_ACTIVATE(WA_ACTIVE)
if ($ClickX -ge 0) {
  [void][CadoraPost]::PostMessage($h, 0x0200, [IntPtr]0, (MakeLParam $ClickX $ClickY))   # WM_MOUSEMOVE
  [void][CadoraPost]::PostMessage($h, 0x0201, [IntPtr]1, (MakeLParam $ClickX $ClickY))   # WM_LBUTTONDOWN
  [void][CadoraPost]::PostMessage($h, 0x0202, [IntPtr]0, (MakeLParam $ClickX $ClickY))   # WM_LBUTTONUP
  Start-Sleep -Milliseconds 300
}
if ($VKey -ne 0) {
  [void][CadoraPost]::PostMessage($h, 0x0100, [IntPtr]$VKey, [IntPtr](1 -bor ($Scan -shl 16)))                              # WM_KEYDOWN
  [void][CadoraPost]::PostMessage($h, 0x0101, [IntPtr]$VKey, [IntPtr]([int64]1 -bor ($Scan -shl 16) -bor (3 -shl 30)))      # WM_KEYUP
}
if ($SysKey -ne 0) {
  # Alt 같은 시스템 키 하나를 눌렀다 뗀다(WM_SYSKEYDOWN/UP). Alt만 눌렀다 떼면 Electron은 숨은 메뉴 줄을 보였다 숨긴다.
  [void][CadoraPost]::PostMessage($h, 0x0104, [IntPtr]$SysKey, [IntPtr](1 -bor (0x38 -shl 16) -bor (1 -shl 29)))
  [void][CadoraPost]::PostMessage($h, 0x0105, [IntPtr]$SysKey, [IntPtr]([int64]1 -bor (0x38 -shl 16) -bor (1 -shl 29) -bor (3 -shl 30)))
}
if ($Shot) {
  # 웹 뷰(네이티브)까지 합친 창 모습. 다른 창에 가려져 있어도 창 내용만 찍는다(PW_RENDERFULLCONTENT).
  Add-Type -AssemblyName System.Drawing
  $r = New-Object CadoraPost+RECT
  [void][CadoraPost]::GetWindowRect($h, [ref]$r)
  $bmp = New-Object System.Drawing.Bitmap ($r.R - $r.L), ($r.B - $r.T)
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $hdc = $g.GetHdc()
  [void][CadoraPost]::PrintWindow($h, $hdc, 2)
  $g.ReleaseHdc($hdc); $g.Dispose()
  $bmp.Save($Shot, [System.Drawing.Imaging.ImageFormat]::Png); $bmp.Dispose()
}
if ($Deactivate) { [void][CadoraPost]::PostMessage($h, 0x0006, [IntPtr]0, [IntPtr]::Zero) }  # WM_ACTIVATE(WA_INACTIVE)
Write-Output 'OK'
