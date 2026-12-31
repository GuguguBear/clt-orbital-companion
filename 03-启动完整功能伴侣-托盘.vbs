Option Explicit
On Error Resume Next
Dim fso, shell, base, exePath, cmd
Set fso = CreateObject("Scripting.FileSystemObject")
Set shell = CreateObject("WScript.Shell")
base = fso.GetParentFolderName(WScript.ScriptFullName)
exePath = shell.ExpandEnvironmentStrings("%LOCALAPPDATA%") & "\CLT-ORBITAL\bin\clt-backend.exe"
If Not fso.FileExists(exePath) Then
  MsgBox "The CLT Rust backend is not installed yet." & vbCrLf & vbCrLf & _
    "From the project folder run:" & vbCrLf & "npm run rust:build" & vbCrLf & "npm run rust:install", _
    vbExclamation, "CLT Companion"
  WScript.Quit 1
End If
shell.CurrentDirectory = base
cmd = """" & exePath & """ --tray"
shell.Run cmd, 0, False
If Err.Number <> 0 Then
  MsgBox "Could not start the CLT Companion launcher." & vbCrLf & Err.Description, vbCritical, "CLT Companion"
  WScript.Quit 1
End If
