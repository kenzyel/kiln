$ErrorActionPreference='Stop'
[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName System.Drawing,System.Runtime.WindowsRuntime
Add-Type -ReferencedAssemblies System.Drawing @"
using System;
using System.Runtime.InteropServices;
public class KilnRead {
 [DllImport("user32.dll")] public static extern int GetWindowLongW(IntPtr h,int n);
 [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern int GetClassNameW(IntPtr h,System.Text.StringBuilder name,int n);
 [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern IntPtr SendMessageTimeoutW(IntPtr h,uint msg,IntPtr count,System.Text.StringBuilder text,uint flags,uint timeout,out IntPtr result);
 public static string Class(int handle){
    var name=new System.Text.StringBuilder(256);
    GetClassNameW(new IntPtr(handle),name,256);
    return name.ToString();
 }
 public static bool HasText(int handle,string literal){
    var value=new System.Text.StringBuilder(6001);
    var h=new IntPtr(handle);
    IntPtr result;
    int style=GetWindowLongW(h,-16);
    return style!=0 && (style&0x820)==0 && SendMessageTimeoutW(h,13,new IntPtr(value.Capacity),value,2,500,out result)!=IntPtr.Zero && value.ToString().Contains(literal);
 }
 [DllImport("user32.dll")] public static extern IntPtr GetWindowDpiAwarenessContext(IntPtr h);
 [StructLayout(LayoutKind.Sequential)] public struct Rect {public int Left, Top, Width, Height;}
 [DllImport("user32.dll")] public static extern bool GetClientRect(IntPtr h, out Rect rect);
 [DllImport("user32.dll")] public static extern bool ClientToScreen(IntPtr h, ref System.Drawing.Point point);
 [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr h, IntPtr dc, uint flags);
 [DllImport("user32.dll")] public static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
}
"@
[void][KilnRead]::SetThreadDpiAwarenessContext([IntPtr](-4))
if ($env:KW_PREVIEW -or $env:KW_BUTTON) {
 Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes,WindowsBase
 $root=[Windows.Automation.AutomationElement]::FromHandle([IntPtr]::new([long]$env:KW_HANDLE))
 $secret=[Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::IsPasswordProperty,$true)
 if($root.FindFirst([Windows.Automation.TreeScope]::Descendants,$secret)){exit 2}
 if($env:KW_FRAME_ONLY -or $env:KW_BUTTON){
  $buttons=@()
  $editors=0
  foreach($kind in 'Button','TabItem','Edit','Document','Pane'){
    $type=[Windows.Automation.ControlType]::$kind
    $filter=[Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::ControlTypeProperty,$type)
    foreach($control in $root.FindAll([Windows.Automation.TreeScope]::Descendants,$filter)){
      $info=$control.Current
      $r=$info.BoundingRectangle
      if(!$info.IsEnabled -or $info.IsOffscreen -or $r.Width -lt 3 -or $r.Height -lt 3){continue}
      if($kind -eq 'Pane'){
        $class=[KilnRead]::Class($info.NativeWindowHandle)
        if($class -match '^(WindowsForms[0-9]+[.])?EDIT([.]|$)'){
          $style=[KilnRead]::GetWindowLongW([IntPtr]::new($info.NativeWindowHandle),-16)
          if(!$style -or ($style -band 32)){exit 2}
          if(!($style -band 2048)){$editors++}
          continue
        }
        if($class -notmatch '^(WindowsForms[0-9]+[.])?BUTTON([.]|$)'){continue}
      }
      if($kind -eq 'Edit' -or $kind -eq 'Document'){$editors++;continue}
      if($info.Name){
        $origin=[Drawing.Point]::new(0,0)
        if(![KilnRead]::ClientToScreen([IntPtr]::new([long]$env:KW_HANDLE),[ref]$origin)){exit 3}
        $buttons+=@{name=$info.Name.Trim();x=[int]($r.Left+$r.Width/2-$origin.X);y=[int]($r.Top+$r.Height/2-$origin.Y)}
      }
    }
  }
  if($env:KW_BUTTON){ConvertTo-Json -InputObject $buttons -Compress;exit 0}
  $hints=@{buttons=@($buttons|Select-Object -First 32|ForEach-Object {$_.name.Substring(0,[Math]::Min(80,$_.name.Length))});editors=$editors}
 }
}
if ($env:KW_FOCUS) {
 Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes,WindowsBase
 $root=[Windows.Automation.AutomationElement]::FromHandle([IntPtr]::new([long]$env:KW_HANDLE))
 $field=[Windows.Automation.AutomationElement]::FocusedElement
 $info=$field.Current
 if($info.IsPassword -or !$info.IsEnabled -or !$info.HasKeyboardFocus -or $info.IsOffscreen){exit 1}
 $nativeEdit=([KilnRead]::Class($info.NativeWindowHandle) -match '^(WindowsForms[0-9]+[.])?EDIT([.]|$)')
 if($nativeEdit){
   $style=[KilnRead]::GetWindowLongW([IntPtr]::new($info.NativeWindowHandle),-16)
   if(!$style -or ($style -band 0x820)){exit 1}
 }
 if(!$nativeEdit -and $info.ControlType -notin @([Windows.Automation.ControlType]::Edit,[Windows.Automation.ControlType]::Document)){exit 1}
 if($info.Name -match 'password|sandi|PIN\b|passcode|token|credential|verification|verifikasi|terminal|console'){exit 1}
 $node=$field
 for($i=0;$node -and $i -lt 48;$i++){
  if([Windows.Automation.Automation]::Compare($node,$root)){
   if($env:KW_PROOF){
    if($nativeEdit){
     if(![KilnRead]::HasText($info.NativeWindowHandle,$env:KW_PROOF)){exit 1}
     Write-Output 'editable';exit 0
    }
    try{$value=$field.GetCurrentPattern([Windows.Automation.ValuePattern]::Pattern).Current.Value}
    catch{$value=$field.GetCurrentPattern([Windows.Automation.TextPattern]::Pattern).DocumentRange.GetText(6000)}
    if(!$value -or !$value.Contains($env:KW_PROOF)){exit 1}
   }
   Write-Output 'editable';exit 0
  }
  $node=[Windows.Automation.TreeWalker]::RawViewWalker.GetParent($node)
 }
 exit 1
}
if ($env:KW_TAB) {
 $tabs=@()
 try {
  Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes,WindowsBase
  $hwnd=[IntPtr]::new([long]$env:KW_HANDLE)
  $origin=[Drawing.Point]::new(0,0)
  if(![KilnRead]::ClientToScreen($hwnd,[ref]$origin)){throw 'position'}
  $root=[Windows.Automation.AutomationElement]::FromHandle($hwnd)
  $cond=[Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::ControlTypeProperty,[Windows.Automation.ControlType]::TabItem)
  $tabs=@(foreach($tab in $root.FindAll([Windows.Automation.TreeScope]::Descendants,$cond)){
   $info=$tab.Current
   $r=$info.BoundingRectangle
   if($info.IsEnabled -and !$info.IsOffscreen -and $info.Name -and $r.Width -gt 8 -and $r.Height -gt 8){
    @{name=$info.Name.Trim();x=[int]($r.Left+$r.Width/2-$origin.X);y=[int]($r.Top+$r.Height/2-$origin.Y)}
   }
  })
 }catch{$tabs=@()}
 if($env:KW_TAB){ConvertTo-Json -InputObject $tabs -Compress;exit 0}
}
if($env:KW_ICON){
 try{
  Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes,WindowsBase
  $h=[IntPtr]::new([long]$env:KW_HANDLE)
  $origin=[Drawing.Point]::new(0,0)
  if(![KilnRead]::ClientToScreen($h,[ref]$origin)){throw 'position'}
  $root=[Windows.Automation.AutomationElement]::FromHandle($h)
  $cond=[Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::ControlTypeProperty,[Windows.Automation.ControlType]::Button)
  $buttons=$root.FindAll([Windows.Automation.TreeScope]::Descendants,$cond)
  $matchesFound=@(foreach($button in $buttons){
   $info=$button.Current
   if($info.IsEnabled -and !$info.IsOffscreen -and ($env:KW_ICON.Split('|') -contains $info.Name.Trim())){
    $r=$info.BoundingRectangle
    if($r.Width -gt 0 -and $r.Height -gt 0){@{x=[int]($r.Left+$r.Width/2-$origin.X);y=[int]($r.Top+$r.Height/2-$origin.Y)}}
   }
  })
  if($matchesFound.Count -gt 0 -and !$env:KW_PREVIEW){ConvertTo-Json -InputObject $matchesFound -Compress;exit 0}
 }catch{}
}
$handle=[IntPtr]::new([long]$env:KW_HANDLE)
$ctx=[KilnRead]::GetWindowDpiAwarenessContext($handle)
$old=[KilnRead]::SetThreadDpiAwarenessContext($ctx)
$rect=[KilnRead+Rect]::new()
if (![KilnRead]::GetClientRect($handle,[ref]$rect)){throw 'window unavailable'}
if ($rect.Width -le 0 -or $rect.Height -le 0){exit 3}
if ($rect.Width -gt 4096 -or $rect.Height -gt 4096){throw 'window too large'}
$bitmap=[Drawing.Bitmap]::new($rect.Width,$rect.Height,[Drawing.Imaging.PixelFormat]::Format32bppRgb)
$g=[Drawing.Graphics]::FromImage($bitmap)
$dc=$g.GetHdc()
try {if(![KilnRead]::PrintWindow([IntPtr]::new([long]$env:KW_HANDLE),$dc,3)){throw 'capture failed'}}
finally {$g.ReleaseHdc($dc);$g.Dispose();[void][KilnRead]::SetThreadDpiAwarenessContext($old)}
# PrintWindow returns pixels in the target's DPI context. Map to Kiln client coordinates.
if ($bitmap.Width -ne [int]$env:KW_WIDTH -or $bitmap.Height -ne [int]$env:KW_HEIGHT){
 $scaled=[Drawing.Bitmap]::new([int]$env:KW_WIDTH,[int]$env:KW_HEIGHT,[Drawing.Imaging.PixelFormat]::Format32bppRgb)
 $g=[Drawing.Graphics]::FromImage($scaled)
 $g.InterpolationMode=[Drawing.Drawing2D.InterpolationMode]::NearestNeighbor
 $g.PixelOffsetMode=[Drawing.Drawing2D.PixelOffsetMode]::Half
 $g.DrawImage($bitmap,0,0,$scaled.Width,$scaled.Height)
 $g.Dispose()
 $bitmap.Dispose()
 $bitmap=$scaled
}
if($env:KW_PREVIEW){
 # Send the preview and the detector input from the same frame, in memory only.
 $scale=[Math]::Min(1.0, 960.0/[Math]::Max($bitmap.Width,$bitmap.Height))
 $preview=[Drawing.Bitmap]::new($bitmap,[Math]::Max(1,[int]($bitmap.Width*$scale)),[Math]::Max(1,[int]($bitmap.Height*$scale)))
 $first=$preview.GetPixel(0,0).ToArgb()
 $different=$false
 for($y=0;$y -lt $preview.Height -and !$different;$y+=6){
  for($x=0;$x -lt $preview.Width;$x+=6){
   if($preview.GetPixel($x,$y).ToArgb() -ne $first){$different=$true;break}
  }
 }
 if(!$different){exit 2}
 $buffer=[IO.MemoryStream]::new()
 $preview.Save($buffer,[Drawing.Imaging.ImageFormat]::Png)
 $preview.Dispose()
 $outStream=[Console]::OpenStandardOutput()
 $outStream.Write([BitConverter]::GetBytes([int]$buffer.Length),0,4)
 $buffer.WriteTo($outStream)
 $buffer.Dispose()
 $outStream.Flush()
 if($env:KW_FRAME_ONLY){$bitmap.Dispose();ConvertTo-Json -InputObject $hints -Compress;exit 0}
 if($matchesFound.Count -gt 0){$bitmap.Dispose();ConvertTo-Json -InputObject $matchesFound -Compress;exit 0}
}
if($env:KW_ICON){
 $lock=$bitmap.LockBits([Drawing.Rectangle]::new(0,0,$bitmap.Width,$bitmap.Height),[Drawing.Imaging.ImageLockMode]::ReadOnly,$bitmap.PixelFormat)
 $pixels=[byte[]]::new($lock.Stride*$bitmap.Height)
 [Runtime.InteropServices.Marshal]::Copy($lock.Scan0,$pixels,0,$pixels.Length)
 $bitmap.UnlockBits($lock)
 $bitmap.Dispose()
 [Console]::OpenStandardOutput().Write($pixels,0,$pixels.Length)
 exit 0
}
$stream=[IO.MemoryStream]::new()
$bitmap.Save($stream,[Drawing.Imaging.ImageFormat]::Png)
$bitmap.Dispose()
$stream.Position=0
$random=[IO.WindowsRuntimeStreamExtensions]::AsRandomAccessStream($stream)
$null=[Windows.Graphics.Imaging.BitmapDecoder,Windows.Graphics.Imaging,ContentType=WindowsRuntime]
$null=[Windows.Graphics.Imaging.SoftwareBitmap,Windows.Graphics.Imaging,ContentType=WindowsRuntime]
$null=[Windows.Media.Ocr.OcrEngine,Windows.Foundation,ContentType=WindowsRuntime]
$null=[Windows.Media.Ocr.OcrResult,Windows.Foundation,ContentType=WindowsRuntime]
$method=[System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {$_.Name -eq 'AsTask' -and $_.IsGenericMethod -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation' + [char]96 + '1'} | Select-Object -First 1
function Wait-Operation($op,$type){
 $task=$method.MakeGenericMethod($type).Invoke($null,@($op))
 $task.GetAwaiter().GetResult()
}
$decoder=Wait-Operation ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($random)) ([Windows.Graphics.Imaging.BitmapDecoder])
$img=Wait-Operation ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
$engine=[Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages()
$result=Wait-Operation ($engine.RecognizeAsync($img)) ([Windows.Media.Ocr.OcrResult])
$lines=@(foreach($line in $result.Lines){
 $words=@(foreach($word in $line.Words){
  $r=$word.BoundingRect
  @{text=$word.Text;x=[int]$r.X;y=[int]$r.Y;w=[int]$r.Width;h=[int]$r.Height}
 })
 @{words=$words}
})
ConvertTo-Json -InputObject $lines -Depth 5 -Compress
