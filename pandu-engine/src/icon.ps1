# Locate only a matching, unobscured desktop shortcut. Never click from this helper.
$ErrorActionPreference='Stop'
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
$wanted=$env:PANDU_ICON_NAME
if($wanted -in 'chrome','chrome.exe'){$wanted='Google Chrome'}
$root=[System.Windows.Automation.AutomationElement]::RootElement
$children=[System.Windows.Automation.TreeScope]::Children
$all=[System.Windows.Automation.Condition]::TrueCondition
foreach($win in $root.FindAll($children,$all)){
 if($win.Current.ClassName -notin 'Progman','WorkerW'){continue}
 $condition=New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ControlTypeProperty,[System.Windows.Automation.ControlType]::ListItem)
 foreach($item in $win.FindAll([System.Windows.Automation.TreeScope]::Descendants,$condition)){
  if($item.Current.Name -ne $wanted -or $item.Current.IsOffscreen){continue}
  $r=$item.Current.BoundingRectangle
  if($r.IsEmpty){continue}
  $x=[int]($r.Left+$r.Width/2)
  $y=[int]($r.Top+$r.Height/2)
  $p=New-Object Windows.Point($x,$y)
  $hit=[System.Windows.Automation.AutomationElement]::FromPoint($p)
  if($hit.Current.Name -eq $wanted -and $hit.Current.ProcessId -eq $item.Current.ProcessId){Write-Output "$x $y";exit}
 }
}
