# Page d'aperçu entre le choix du dossier et l'installation : diaporama + présentation.
# Tout est défini dans la macro : elle est insérée après le chargement de MUI2.
!macro customPageAfterChangeDir
  !ifndef BUILD_UNINSTALLER
    !include nsDialogs.nsh
    !include LogicLib.nsh

    Var FTImgCtl
    Var FTImgHandle
    Var FTCapCtl
    Var FTIdx

    Function FTShowSlide
      ${If} $FTImgHandle != ""
        ${NSD_FreeImage} $FTImgHandle
      ${EndIf}
      ${NSD_SetImage} $FTImgCtl "$PLUGINSDIR\preview$FTIdx.bmp" $FTImgHandle
      ${If} $FTIdx == 0
        ${NSD_SetText} $FTCapCtl "Maintenant : parcourez vos dossiers sauvegardés comme dans l'Explorateur Windows."
      ${ElseIf} $FTIdx == 1
        ${NSD_SetText} $FTCapCtl "Molette vers l'avant : remontez dans le temps. Les fichiers supprimés ou déplacés réapparaissent ; clic droit pour les restaurer."
      ${Else}
        ${NSD_SetText} $FTCapCtl "Réglages : choisissez la clé USB, les dossiers à protéger et la fréquence des sauvegardes."
      ${EndIf}
    FunctionEnd

    Function FTNextSlide
      IntOp $FTIdx $FTIdx + 1
      IntOp $FTIdx $FTIdx % 3
      Call FTShowSlide
    FunctionEnd

    Function FTPreviewPage
      !insertmacro MUI_HEADER_TEXT "À quoi sert Backin-Time ?" "Votre machine à remonter le temps pour vos fichiers."
      nsDialogs::Create 1018
      Pop $0
      ${If} $0 == error
        Abort
      ${EndIf}
      InitPluginsDir
      File "/oname=$PLUGINSDIR\preview0.bmp" "${BUILD_RESOURCES_DIR}\preview0.bmp"
      File "/oname=$PLUGINSDIR\preview1.bmp" "${BUILD_RESOURCES_DIR}\preview1.bmp"
      File "/oname=$PLUGINSDIR\preview2.bmp" "${BUILD_RESOURCES_DIR}\preview2.bmp"
      ${NSD_CreateBitmap} 0 0 170u 100u ""
      Pop $FTImgCtl
      ${NSD_CreateLabel} 0 104u 170u 36u ""
      Pop $FTCapCtl
      ${NSD_CreateLabel} 178u 0 122u 140u "Backin-Time copie vos dossiers (Bureau, Documents, Images…) sur une clé USB ou un disque externe, puis garde chaque version.$\r$\n$\r$\n• Remontez dans le temps à la molette$\r$\n• Récupérez un fichier supprimé ou déplacé$\r$\n• Travaille discrètement en arrière-plan$\r$\n• Ne touche pas aux fichiers ouverts$\r$\n• N'envoie rien sur Internet"
      Pop $0
      StrCpy $FTIdx 0
      StrCpy $FTImgHandle ""
      Call FTShowSlide
      ${NSD_CreateTimer} FTNextSlide 4500
      nsDialogs::Show
      ${NSD_KillTimer} FTNextSlide
      ${If} $FTImgHandle != ""
        ${NSD_FreeImage} $FTImgHandle
      ${EndIf}
    FunctionEnd

    Page custom FTPreviewPage
  !endif
!macroend
