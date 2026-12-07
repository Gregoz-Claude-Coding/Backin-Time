# Page d'aperçu (diaporama) entre le choix du dossier et l'installation.
# Tout est défini dans la macro : elle est insérée après le chargement de MUI2.
!macro customPageAfterChangeDir
  !ifndef BUILD_UNINSTALLER
    !include nsDialogs.nsh
    !include LogicLib.nsh

    Var FTImgCtl
    Var FTImgHandle
    Var FTIdx

    Function FTShowSlide
      ${If} $FTImgHandle != ""
        ${NSD_FreeImage} $FTImgHandle
      ${EndIf}
      ${NSD_SetImage} $FTImgCtl "$PLUGINSDIR\preview$FTIdx.bmp" $FTImgHandle
    FunctionEnd

    Function FTNextSlide
      IntOp $FTIdx $FTIdx + 1
      IntOp $FTIdx $FTIdx % 3
      Call FTShowSlide
    FunctionEnd

    Function FTPreviewPage
      !insertmacro MUI_HEADER_TEXT "Aperçu de FilesTimer" "Remontez dans le temps avec la molette et récupérez vos fichiers."
      nsDialogs::Create 1018
      Pop $0
      ${If} $0 == error
        Abort
      ${EndIf}
      InitPluginsDir
      File "/oname=$PLUGINSDIR\preview0.bmp" "${BUILD_RESOURCES_DIR}\preview0.bmp"
      File "/oname=$PLUGINSDIR\preview1.bmp" "${BUILD_RESOURCES_DIR}\preview1.bmp"
      File "/oname=$PLUGINSDIR\preview2.bmp" "${BUILD_RESOURCES_DIR}\preview2.bmp"
      ${NSD_CreateBitmap} 0 0 100% 100% ""
      Pop $FTImgCtl
      StrCpy $FTIdx 0
      StrCpy $FTImgHandle ""
      Call FTShowSlide
      ${NSD_CreateTimer} FTNextSlide 2800
      nsDialogs::Show
      ${NSD_KillTimer} FTNextSlide
      ${If} $FTImgHandle != ""
        ${NSD_FreeImage} $FTImgHandle
      ${EndIf}
    FunctionEnd

    Page custom FTPreviewPage
  !endif
!macroend
