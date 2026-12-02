Option Explicit

If WScript.Arguments.Count <> 3 Then WScript.Quit 2

Dim shell, command
Set shell = CreateObject("WScript.Shell")
command = Quote(WScript.Arguments(0)) & " -NoLogo -NoProfile -NonInteractive -WindowStyle Hidden" & _
    " -File " & Quote(WScript.Arguments(1)) & " -LogPath " & Quote(WScript.Arguments(2))

' Use the GUI script host, hide PowerShell at launch, and pass its exit code back to Task Scheduler.
WScript.Quit shell.Run(command, 0, True)

Function Quote(value)
    Quote = Chr(34) & value & Chr(34)
End Function
