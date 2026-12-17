!macro customUnInstall
  DeleteRegKey HKCU "Software\Google\Chrome\NativeMessagingHosts\local.captions.assistant"
  SetShellVarContext current
  Delete "$APPDATA\caption-assistant\Bridge.exe"
  Delete "$APPDATA\caption-assistant\native-host.json"
  Delete "$APPDATA\caption-assistant\chrome-setup-v2"
!macroend
