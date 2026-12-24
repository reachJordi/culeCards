;; Ganchos del instalador NSIS de CULÉ CARDS.
;;
;; Los datos de la colección viven en %APPDATA%\CuleCards (ARQUITECTURA §3), no en la carpeta
;; del identificador que limpia Tauri. Al desinstalar solo se borran si el usuario marca
;; expresamente la casilla, y nunca durante una actualización.

!macro NSIS_HOOK_POSTUNINSTALL
  ${If} $DeleteAppDataCheckboxState = 1
  ${AndIf} $UpdateMode <> 1
    SetShellVarContext current
    DetailPrint "Eliminando los datos de la colección: $APPDATA\CuleCards"
    RmDir /r "$APPDATA\CuleCards"
  ${EndIf}
!macroend
