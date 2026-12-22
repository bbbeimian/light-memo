Set WshShell = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
projectDir = fso.GetParentFolderName(WScript.ScriptFullName)
WshShell.CurrentDirectory = projectDir

pythonw = "pythonw.exe"
condaPrefix = WshShell.ExpandEnvironmentStrings("%CONDA_PREFIX%")
If condaPrefix <> "%CONDA_PREFIX%" And fso.FileExists(condaPrefix & "\pythonw.exe") Then
    pythonw = condaPrefix & "\pythonw.exe"
ElseIf fso.FileExists(projectDir & "\.venv\Scripts\pythonw.exe") Then
    pythonw = projectDir & "\.venv\Scripts\pythonw.exe"
End If

appScript = projectDir & "\windows\app.py"
WshShell.Run """" & pythonw & """ """ & appScript & """", 0, False
