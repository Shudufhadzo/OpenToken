import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { win32 as path } from 'node:path';

function signTool(env) {
  const override = env.OPENTOKEN_SIGNTOOL;
  if (override) {
    if (!path.isAbsolute(override) || path.basename(override).toLowerCase() !== 'signtool.exe' || /["\r\n]/.test(override)) {
      throw new Error('OPENTOKEN_SIGNTOOL must be the absolute path to signtool.exe.');
    }
    return override;
  }
  const bin = path.join(env['ProgramFiles(x86)'] || 'C:/Program Files (x86)', 'Windows Kits/10/bin');
  const versions = existsSync(bin) ? readdirSync(bin).filter(name => /^\d+(\.\d+){3}$/.test(name)) : [];
  for (const version of versions.sort((a, b) => b.localeCompare(a, 'en', { numeric: true }))) {
    const exe = path.join(bin, version, 'x64/signtool.exe');
    if (existsSync(exe)) return exe;
  }
  throw new Error('Install Windows SDK signing tools or set OPENTOKEN_SIGNTOOL.');
}

// Only sign on an explicit request. The key stays with the Windows certificate provider.
export function windowsSigner(enabled, env = process.env, run = execFileSync) {
  if (!enabled) return null;
  const testOnly = enabled === 'test';
  const thumbprint = env.OPENTOKEN_SIGN_THUMBPRINT?.trim().toUpperCase();
  if (!/^[A-F0-9]{40}$/.test(thumbprint)) {
    throw new Error('For --sign, set OPENTOKEN_SIGN_THUMBPRINT to the 40-digit hex thumbprint of your code signing certificate.');
  }
  const store = env.OPENTOKEN_SIGN_STORE ?? 'CurrentUser';
  if (!['CurrentUser', 'LocalMachine'].includes(store)) throw new Error('OPENTOKEN_SIGN_STORE must be CurrentUser or LocalMachine.');
  const tool = signTool(env);
  const powershell = path.join(env.SystemRoot || 'C:/Windows', 'System32/WindowsPowerShell/v1.0/powershell.exe');
  const options = { stdio: 'inherit', windowsHide: true, timeout: 120_000 };
  const check = (script, file = '') => run(powershell, [
    '-NoProfile', '-NonInteractive', '-Command', "$ErrorActionPreference = 'Stop'\n" +
      "Import-Module (Join-Path $PSHOME 'Modules/Microsoft.PowerShell.Security/Microsoft.PowerShell.Security.psd1')\n" + script,
  ], { ...options, env: { ...env, OPENTOKEN_SIGN_FILE: file } });
  const certificatePolicy = testOnly ? `
    if ($cert.Subject -ne 'CN=OpenToken Local Test' -or $cert.Subject -ne $cert.Issuer -or
        $cert.NotBefore -gt (Get-Date) -or $cert.NotAfter -lt (Get-Date)) { throw 'Expected the OpenToken local test certificate.' }
  ` : `
    if ($cert.Subject -eq $cert.Issuer -or !$cert.Verify()) { throw 'A valid, trusted publisher certificate is required.' }
  `;
  check(`
    $cert = Get-ChildItem -Path 'Cert:\\${store}\\My' -CodeSigningCert |
      Where-Object { $_.Thumbprint -eq '${thumbprint}' }
    if (!$cert -or !$cert.HasPrivateKey) { throw 'No matching code signing certificate with a private key.' }
  ` + certificatePolicy);

  // /sha1 identifies the certificate. Both the file and RFC 3161 timestamp use SHA-256.
  const sign = ['sign', ...(store === 'LocalMachine' ? ['/sm'] : []), '/s', 'My', '/sha1', thumbprint,
    '/fd', 'SHA256', ...(testOnly ? [] : ['/tr', 'http://timestamp.digicert.com', '/td', 'SHA256'])];
  function verify(file) {
    if (testOnly) {
      // Accept only the expected CERT_E_UNTRUSTEDROOT result and exact test
      // identity. Do not install a trust anchor or relax publisher verification.
      check(`
        $signature = Get-AuthenticodeSignature -LiteralPath $env:OPENTOKEN_SIGN_FILE
        $untrusted = [ComponentModel.Win32Exception]::new([int]0x800B0109).Message.Trim()
        if ($signature.SignerCertificate.Thumbprint -ne '${thumbprint}' -or
            $signature.StatusMessage.Trim() -ne $untrusted) { throw 'Unexpected test signature or trust status.' }
      `, file);
      return;
    }
    run(tool, ['verify', '/pa', '/all', '/tw', file], options);
    check(`
      $signature = Get-AuthenticodeSignature -LiteralPath $env:OPENTOKEN_SIGN_FILE
      if ($signature.Status -ne 'Valid' -or $signature.SignerCertificate.Thumbprint -ne '${thumbprint}' -or
          !$signature.TimeStamperCertificate) { throw 'Expected a trusted, timestamped signature from the selected publisher.' }
    `, file);
  }
  return {
    testOnly,
    sign(file) {
      run(tool, [...sign, file], options);
      verify(file);
    },
    verify,
    // Inno quotes $f and interprets $q and $$ as a quote and literal dollar sign.
    compilerArgs: ['/DOpenTokenSign', '/SOpenTokenSign=$q' + tool.replaceAll('$', () => '$$') + '$q ' + sign.join(' ') + ' $f'],
  };
}
