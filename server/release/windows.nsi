Unicode true
!include "MUI2.nsh"
Name "Margin Team"
OutFile "Margin-Team-0.2.0-Tauri-Windows-x64.exe"
InstallDir "$LOCALAPPDATA\Programs\Margin Team"
RequestExecutionLevel user
Icon "margin.ico"
SetCompressor zlib
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!define MUI_FINISHPAGE_RUN "$INSTDIR\Margin.exe"
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "Russian"

Section
  SetOutPath "$INSTDIR"
  File "Margin.exe"
  File "WebView2Loader.dll"
  WriteUninstaller "$INSTDIR\Uninstall.exe"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\MarginTeam" "DisplayName" "Margin Team"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\MarginTeam" "UninstallString" '"$INSTDIR\Uninstall.exe"'
  CreateShortcut "$SMPROGRAMS\Margin Team.lnk" "$INSTDIR\Margin.exe" "" "$INSTDIR\Margin.exe"
  CreateShortcut "$DESKTOP\Margin Team.lnk" "$INSTDIR\Margin.exe" "" "$INSTDIR\Margin.exe"
SectionEnd

Section "Uninstall"
  Delete "$SMPROGRAMS\Margin Team.lnk"
  Delete "$DESKTOP\Margin Team.lnk"
  DeleteRegKey HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\MarginTeam"
  Delete "$INSTDIR\Margin.exe"
  Delete "$INSTDIR\WebView2Loader.dll"
  Delete "$INSTDIR\Uninstall.exe"
  RMDir "$INSTDIR"
SectionEnd
