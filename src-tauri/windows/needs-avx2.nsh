; ==============================================================
; The Windows setup file with the search model: a look at the processor first
;
; The app with the local search model needs a processor with AVX2 (Intel
; Haswell, AMD Excavator and newer, from about 2013). On an older one it ends
; before a window is drawn, with nothing said (Cargo.toml, local-embeddings).
; So this setup file asks Windows, before it touches anything already
; installed, and names the other setup file, which starts on any 64-bit PC.
;
; A question and not a refusal, because an early Windows 10 may not know the
; answer. With /S nobody can be asked: nothing is installed and it ends with 3.
;
; Used only when that setup file is made: setup-with-search.json names it, and
; .github/workflows/installers.yml builds with it and tries both answers. The
; same file adds Microsoft's C++ runtime, which the search model needs and a new
; Windows does not have; the workflow puts those four files in windows/runtime.
; ==============================================================

!define /ifndef CPU_FEATURE 40 ; PF_AVX2_INSTRUCTIONS_AVAILABLE

!define MUI_CUSTOMFUNCTION_GUIINIT LookAtProcessor

Function LookAtProcessor
  Push $0
  System::Call 'kernel32::IsProcessorFeaturePresent(i ${CPU_FEATURE}) i .r0'
  StrCmp $0 0 0 fine
  MessageBox MB_YESNO|MB_ICONEXCLAMATION|MB_DEFBUTTON2 "This setup file is for PCs from about 2013 on, and this PC's processor seems to be older. The app would not open on it.$\r$\n$\r$\nPlease use the setup file for older PCs instead. It is on the same page, and works on every 64-bit PC. Nothing has been changed.$\r$\n$\r$\nInstall this one anyway?" /SD IDNO IDYES fine
  SetErrorLevel 3
  Quit
  fine:
  Pop $0
FunctionEnd

; With /S no window opens, so it looks here instead.
!macro NSIS_HOOK_PREINSTALL
  ${If} ${Silent}
    Call LookAtProcessor
  ${EndIf}
!macroend
