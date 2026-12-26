[Setup]
AppId=OpenToken.Windows
AppName=OpenToken
AppVersion={#Version}
AppPublisher=OpenToken contributors
AppPublisherURL=https://github.com/Shudufhadzo/OpenToken
AppSupportURL=https://github.com/Shudufhadzo/OpenToken/issues
VersionInfoVersion={#Version}.0
VersionInfoDescription=OpenToken Setup
DefaultDirName={localappdata}\Programs\OpenToken
DisableDirPage=yes
DisableProgramGroupPage=yes
DisableWelcomePage=no
PrivilegesRequired=lowest
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
MinVersion=10.0.19041
SetupIconFile={#Payload}\OpenToken.ico
UninstallDisplayIcon={app}\OpenToken.exe
OutputBaseFilename=OpenToken-Setup-{#Version}-x64
Compression=lzma2/normal
SolidCompression=yes
WizardStyle=modern
CloseApplications=yes
RestartApplications=no
CloseApplicationsFilter=OpenToken.exe
UsePreviousAppDir=no
CreateUninstallRegKey=not IsVerification

[Files]
Source: "{#Payload}\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs; Excludes: "*.pdb"

[Icons]
Name: "{userprograms}\OpenToken"; Filename: "{app}\OpenToken.exe"; WorkingDir: "{app}"; Check: not IsVerification

[Run]
Filename: "{app}\OpenToken.exe"; Description: "Open OpenToken"; WorkingDir: "{app}"; Flags: postinstall nowait skipifsilent

[Code]
function IsVerification: Boolean;
begin
  Result := WizardSilent and (ExpandConstant('{param:VERIFYINSTALL|0}') = '1');
end;

procedure CurStepChanged(CurStep: TSetupStep);
var
  Key, Value, Exe: String;
begin
  if CurStep <> ssPostInstall then Exit;
  if IsVerification then Exit;
  Key := 'Software\Microsoft\Windows\CurrentVersion\Run';
  Exe := ExpandConstant('{app}\OpenToken.exe');
  if RegQueryStringValue(HKCU, Key, 'OpenToken', Value) and
     ((CompareText(Value, Exe) = 0) or (CompareText(Value, '"' + Exe + '"') = 0)) then
    RegWriteStringValue(HKCU, Key, 'OpenToken', '"' + Exe + '" --background');
end;

procedure CurUninstallStepChanged(CurUninstallStep: TUninstallStep);
var
  Key, Value, Exe: String;
begin
  if CurUninstallStep <> usUninstall then Exit;
  Key := 'Software\Microsoft\Windows\CurrentVersion\Run';
  Exe := ExpandConstant('{app}\OpenToken.exe');
  if RegQueryStringValue(HKCU, Key, 'OpenToken', Value) and
     ((CompareText(Value, '"' + Exe + '" --background') = 0) or
      (CompareText(Value, '"' + Exe + '"') = 0) or
      (CompareText(Value, Exe) = 0)) then
    RegDeleteValue(HKCU, Key, 'OpenToken');
end;
