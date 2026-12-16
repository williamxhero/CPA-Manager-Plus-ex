Option Explicit

If WScript.Arguments.Count <> 6 Then WScript.Quit 1

Dim shell, command, index
Set shell = CreateObject("WScript.Shell")
command = """" & shell.ExpandEnvironmentStrings("%SystemRoot%") & _
    "\System32\WindowsPowerShell\v1.0\powershell.exe"" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File"
For index = 0 To WScript.Arguments.Count - 1
    command = command & " """ & WScript.Arguments(index) & """"
Next

WScript.Quit shell.Run(command, 0, True)
