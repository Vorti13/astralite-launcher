; Pendant l'installation, l'image d'Astralite remplace la petite fenêtre grise de Windows.
; Appelé juste après l'affichage de cette fenêtre.
!ifndef BUILD_UNINSTALLER
; définir cette macro retire ces deux lignes du modèle : on les remet
!include "getProcessInfo.nsh"
Var pid
!macro customCheckAppRunning
  ; d'abord la vérification : son message doit rester visible
  !insertmacro IS_POWERSHELL_AVAILABLE
  !insertmacro _CHECK_APP_RUNNING
  ${IfNot} ${Silent}
    InitPluginsDir
    File "/oname=$PLUGINSDIR\installation.bmp" "${BUILD_RESOURCES_DIR}\installation.bmp"
    ; fenêtre sans bordure, au centre, à l'échelle de l'écran (96 points = 100 %)
    System::Call 'user32::GetDC(p 0) p.r0'
    System::Call 'gdi32::GetDeviceCaps(p r0, i 88) i.r1'
    System::Call 'user32::ReleaseDC(p 0, p r0)'
    IntOp $2 640 * $1
    IntOp $2 $2 / 96
    IntOp $3 360 * $1
    IntOp $3 $3 / 96
    System::Call 'user32::GetSystemMetrics(i 0) i.r4'
    System::Call 'user32::GetSystemMetrics(i 1) i.r5'
    IntOp $4 $4 - $2
    IntOp $4 $4 / 2
    IntOp $5 $5 - $3
    IntOp $5 $5 / 2
    ; WS_POPUP | WS_VISIBLE | SS_BITMAP, absente de la barre des tâches, jamais au-dessus des messages
    System::Call 'user32::CreateWindowEx(i 0x80, t "STATIC", t "Astralite", i 0x9000000E, i r4, i r5, i r2, i r3, p 0, p 0, p 0, p 0) p.r6'
    System::Call 'user32::LoadImage(p 0, t "$PLUGINSDIR\installation.bmp", i 0, i r2, i r3, i 0x10) p.r7'
    SendMessage $6 0x172 0 $7
    System::Call 'user32::SetForegroundWindow(p r6)'
    System::Call 'user32::UpdateWindow(p r6)'
    HideWindow
  ${EndIf}
!macroend
!endif
