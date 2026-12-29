import assert from 'node:assert/strict';
import test from 'node:test';
import { windowsSigner } from '../scripts/windows-signing.mjs';

const env = {
  OPENTOKEN_SIGN_THUMBPRINT: 'ab'.repeat(20),
  OPENTOKEN_SIGNTOOL: 'C:\\Windows Kits\\x64\\signtool.exe',
};

test('Signing is opt-in and never silently selects a certificate or runs arbitrary compiler arguments', () => {
  const unexpected = () => assert.fail('No commands should run');
  assert.equal(windowsSigner(false, env, unexpected), null);
  for (const value of [undefined, '', 'a'.repeat(39), 'g'.repeat(40), 'ab'.repeat(20) + ' /a']) {
    assert.throws(() => windowsSigner(true, { ...env, OPENTOKEN_SIGN_THUMBPRINT: value }, unexpected), /THUMBPRINT/);
  }
  assert.throws(() => windowsSigner(true, { ...env, OPENTOKEN_SIGN_STORE: 'Root' }, unexpected), /STORE/);
  assert.throws(() => windowsSigner(true, { ...env, OPENTOKEN_SIGNTOOL: 'signtool.exe' }, unexpected), /SIGNTOOL/);
  assert.throws(() => windowsSigner(true, env, () => { throw new Error('No certificate'); }), /No certificate/);
});

test('App and Inno use the same Windows identity, SHA-256 digest and RFC 3161 timestamp arguments', () => {
  for (const store of ['CurrentUser', 'LocalMachine']) {
    const calls = [];
    const signer = windowsSigner(true, { ...env, OPENTOKEN_SIGN_STORE: store }, (...args) => calls.push(args));
    const file = "C:\\Test build's files\\OpenToken.exe";
    signer.sign(file);
    const [preflight, signed, verified, identity] = calls;
    assert.ok(preflight[1].at(-1).includes('Cert:\\' + store + '\\My'));
    const args = ['sign', ...(store === 'LocalMachine' ? ['/sm'] : []), '/s', 'My', '/sha1', 'AB'.repeat(20),
      '/fd', 'SHA256', '/tr', 'http://timestamp.digicert.com', '/td', 'SHA256'];
    assert.deepEqual(signed.slice(0, 2), [env.OPENTOKEN_SIGNTOOL, [...args, file]]);
    assert.deepEqual(signer.compilerArgs, ['/DOpenTokenSign', '/SOpenTokenSign=$q' + env.OPENTOKEN_SIGNTOOL + '$q ' + args.join(' ') + ' $f']);
    assert.deepEqual(verified.slice(0, 2), [env.OPENTOKEN_SIGNTOOL, ['verify', '/pa', '/all', '/tw', file]]);
    assert.equal(identity[2].env.OPENTOKEN_SIGN_FILE, file);
    assert.ok(identity[1].at(-1).includes('AB'.repeat(20)));
    assert.match(identity[1].at(-1), /TimeStamperCertificate/);
  }
});

test('A signing, timestamp, trust or publisher check failure aborts the build', () => {
  for (const failure of [2, 3, 4]) {
    let step = 0;
    const signer = windowsSigner(true, env, () => {
      if (++step === failure) throw new Error('Signing requirement failed');
    });
    assert.throws(() => signer.sign('OpenToken.dll'), /Signing requirement failed/);
    assert.equal(step, failure);
  }
});

test('Local test signing uses only the named test identity and expects an untrusted root', () => {
  const calls = [];
  const signer = windowsSigner('test', env, (...args) => calls.push(args));
  signer.sign('OpenToken.exe');
  assert.equal(signer.testOnly, true);
  assert.match(calls[0][1].at(-1), /CN=OpenToken Local Test/);
  assert.doesNotMatch(signer.compilerArgs.join(' '), /http|\/tr /);
  assert.match(calls[2][1].at(-1), /0x800B0109/);
  assert.match(calls[2][1].at(-1), /SignerCertificate.Thumbprint/);
  const release = windowsSigner(true, env, (...args) => calls.push(args));
  assert.equal(release.testOnly, false);
  assert.match(calls[3][1].at(-1), /cert\.Verify\(\)/);
});
