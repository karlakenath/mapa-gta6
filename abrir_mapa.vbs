' Lançador silencioso do Mapa Interativo de GTA 6 (Leonida) em modo Aplicativo
' Executa pythonw iniciar_servidor.py sem janela de console, abrindo o mapa
' em janela própria maximizada (--app=http://127.0.0.1:8000/index.html) com icone_gta6.ico.

Option Explicit

Dim fso, shell, scriptDir, serverScript, pythonwExe, cmd
Set fso = CreateObject("Scripting.FileSystemObject")
Set shell = CreateObject("WScript.Shell")

scriptDir = fso.GetParentFolderName(WScript.ScriptFullName)
serverScript = fso.BuildPath(scriptDir, "iniciar_servidor.py")

shell.CurrentDirectory = scriptDir
pythonwExe = "pythonw"
cmd = pythonwExe & " """ & serverScript & """"

' 0 = oculta qualquer console, False = não bloqueia o VBS
shell.Run cmd, 0, False
