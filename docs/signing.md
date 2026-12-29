# Signing a Windows release

Use a publicly trusted code signing certificate issued to the publisher. The signing account must have access to its private key through the Windows Personal certificate store. Keep the key with the provider or hardware token. OpenToken only takes the public certificate thumbprint. A self-signed certificate will leave other users without a trusted publisher.

Follow the [Windows build prerequisites](development.md#windows-installer) and install the Windows SDK signing tools. The build finds the newest x64 SignTool in the standard SDK directory. Set `OPENTOKEN_SIGNTOOL` to the absolute path to `signtool.exe` for a custom installation.

## Build and check

1. In PowerShell, find the approved publisher certificate. Check the subject, issuer, expiry and private key access.

   ```powershell
   Get-ChildItem -Path Cert:\CurrentUser\My, Cert:\LocalMachine\My -CodeSigningCert |
     Select-Object Subject, Issuer, NotAfter, HasPrivateKey, Thumbprint, PSParentPath
   ```

2. Select that identity and build from a Windows desktop session. For a machine certificate, set `$env:OPENTOKEN_SIGN_STORE = 'LocalMachine'` first. The default is `CurrentUser`.

   ```powershell
   $env:OPENTOKEN_SIGN_THUMBPRINT = Read-Host 'Publisher certificate thumbprint (40 hex digits)'
   npm run build:installer -- --sign --verify
   ```

3. After a successful build, use the matching setup executable and SHA-256 file in `dist/signed/`. Verify the publisher and timestamp again after downloading a published release.

   ```powershell
   Get-AuthenticodeSignature -FilePath .\dist\signed\OpenToken-Setup-*-x64.exe |
     Select-Object Path, Status, SignerCertificate, TimeStamperCertificate
   ```

Without `--sign`, the build creates an unsigned development installer directly in `dist/`. With `--sign`, a missing key, invalid certificate, signing error, timestamp failure or failed signature check stops the build. A failed run can leave files from earlier builds. Only distribute artifacts from a successful run.

## What the build checks

[SignTool](https://learn.microsoft.com/en-us/dotnet/framework/tools/signtool-exe) signs `OpenToken.exe` and `OpenToken.dll`. [Inno Setup](https://jrsoftware.org/ishelp/topic_setup_signtool.htm) uses the same signing identity for Setup and its uninstaller. The certificate thumbprint selects the identity. The files and [DigiCert RFC 3161 timestamps](https://docs.digicert.com/en/software-trust-manager/code-signing/sign-with-third-party-signing-tools/windows-applications/sign-authenticode-files-with-signtool-using-ksp-library.html) use SHA-256. Signing needs network access for timestamps and certificate validation.

The build verifies signatures against Windows trust policy and checks that the signer and timestamp match expectations. With `--verify`, it also installs and upgrades in an isolated directory, compares payload hashes, runs the native checks and verifies the installed uninstaller before running it. Third-party runtimes keep their original files.

Windows trust on the build computer depends on its configured roots. Confirm the publisher on a clean Windows device too. [Microsoft Defender SmartScreen](https://learn.microsoft.com/en-us/windows/apps/package-and-deploy/smartscreen-reputation) also checks publisher and file reputation. Users may still see a warning for a new download even with a valid signature.

## Local signing test

For an isolated exercise of app, installer and uninstaller signing, use a dedicated, non-exportable test identity in the current user's Personal store. Run the creation command once. Keep it out of the trust stores.

```powershell
New-SelfSignedCertificate -Type CodeSigningCert -Subject 'CN=OpenToken Local Test' -CertStoreLocation Cert:\CurrentUser\My -KeyExportPolicy NonExportable -KeyLength 3072 -HashAlgorithm SHA256
```

Select the test certificate's thumbprint as above and run `npm run build:installer -- --test-sign --verify`. This mode expects Windows to report an untrusted root for that exact signer. It omits public timestamping and writes `dist/test-signed/OpenToken-Local-Test-X.Y.Z-x64.exe`. Never publish this test file or ask users to trust the local certificate. The separate `--sign` release path rejects self-signed identities.
