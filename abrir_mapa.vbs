' Lançador silencioso para o Mapa Interativo de GTA 6 (Leonida)
' Executa pythonw iniciar_servidor.py na pasta do projeto sem exibir janela de console.

Option Explicit

Dim fso, shell, scriptDir, serverScript, cmd
Set fso = CreateObject("Scripting.FileSystemObject")
Set shell = CreateObject("WScript.Shell")

scriptDir = fso.GetParentFolderName(WScript.ScriptFullName)
serverScript = fso.BuildPath(scriptDir, "iniciar_servidor.py")

shell.CurrentDirectory = scriptDir
cmd = "pythonw """ & serverScript & """"

' 0 = janela oculta, False = não aguarda o servidor terminar
shell.Run cmd, 0, False
