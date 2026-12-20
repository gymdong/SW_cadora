// Herdr(에이전트 런타임, Apache-2.0)를 빌드 전에 내려받아 resources/herdr/<os>-<arch>에 둔다(electron-builder.yml extraResources).
// 버전과 SHA-256을 고정한다: 내려받은 파일이 다르면 멈춘다. 이미 같은 파일이 있으면 다시 받지 않는다.
//   node scripts/fetch-herdr.mjs            지금 OS용 전부(Windows: x64, macOS: arm64·x64)
//   node scripts/fetch-herdr.mjs mac arm64  하나만
// 출처: https://github.com/herdrdev/herdr/releases/tag/v0.9.5 (자산 digest), LICENSE는 같은 태그의 저장소 파일.
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const VERSION = '0.9.5';
const RELEASE = `https://github.com/herdrdev/herdr/releases/download/v${VERSION}/`;
const LICENSE = {
  url: `https://raw.githubusercontent.com/herdrdev/herdr/v${VERSION}/LICENSE`,
  sha256: 'c71d239df91726fc519c6eb72d318ec65820627232b2f796219e87dcf35d0ab4',
};
const TARGETS = {
  'win-x64': { asset: 'herdr-windows-x86_64.zip', sha256: 'd2c6c9c971c43a0bfdde8c692a9a1a7a45c3e4807cd01ae45662b4734fac1cbf', zip: true },
  'mac-arm64': { asset: 'herdr-macos-aarch64', sha256: 'fb77c2232a05a8035421382c894392f4174e4e38a18e48af3dd0290157c3a7e2' },
  'mac-x64': { asset: 'herdr-macos-x86_64', sha256: '5fb0a908ec7f6745e3e245738b06bfad56c46391c391ab3c0955fbead01f1369' },
};

const root = join(dirname(fileURLToPath(import.meta.url)), '..', 'resources', 'herdr');
const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');

async function download(url, want) {
  for (let attempt = 1; ; attempt++) {
    try {
      const res = await fetch(url, { redirect: 'follow' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const buf = Buffer.from(await res.arrayBuffer());
      const got = sha256(buf);
      if (got !== want) throw new Error(`SHA-256이 달라요: ${url}\n  기대 ${want}\n  받음 ${got}`);
      return buf;
    } catch (e) {
      if (attempt >= 3 || String(e.message).startsWith('SHA-256')) throw e;
      console.warn(`다시 받아요(${attempt}/3): ${url} — ${e.message}`);
      await new Promise((r) => setTimeout(r, 2000 * attempt));
    }
  }
}

async function fetchTarget(key) {
  const t = TARGETS[key];
  if (!t) throw new Error(`모르는 대상: ${key} (가능: ${Object.keys(TARGETS).join(', ')})`);
  const dest = join(root, key);
  const marker = join(dest, '.source');
  const stamp = `${VERSION} ${t.sha256}\n`;
  if (existsSync(marker) && readFileSync(marker, 'utf8') === stamp) {
    console.log(`이미 있어요: ${key} (Herdr ${VERSION})`);
    return;
  }
  console.log(`내려받는 중: ${t.asset}`);
  const buf = await download(RELEASE + t.asset, t.sha256);
  const license = await download(LICENSE.url, LICENSE.sha256);
  const work = mkdtempSync(join(tmpdir(), 'cadora-herdr-'));
  try {
    const out = join(work, 'out');
    mkdirSync(out);
    if (t.zip) {
      // Windows 10 이상의 tar(bsdtar)와 macOS의 tar는 zip을 풀 수 있다. 내용은 위에서 SHA-256으로 확인했다.
      const zip = join(work, t.asset);
      writeFileSync(zip, buf);
      const x = join(work, 'x');
      mkdirSync(x);
      // PATH의 다른 tar(예: Git의 GNU tar)는 zip을 못 푼다. 운영체제의 tar를 쓴다.
      const tar = process.platform === 'win32' ? join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe') : '/usr/bin/tar';
      execFileSync(tar, ['-xf', zip, '-C', x], { stdio: 'inherit' });
      for (const name of ['herdr.exe', 'conpty', 'THIRD-PARTY-NOTICES']) {
        if (!existsSync(join(x, name))) throw new Error(`zip에 ${name}이 없어요`);
        cpSync(join(x, name), join(out, name), { recursive: true });
      }
    } else {
      writeFileSync(join(out, 'herdr'), buf);
      chmodSync(join(out, 'herdr'), 0o755);
    }
    writeFileSync(join(out, 'LICENSE'), license);
    writeFileSync(join(out, 'VERSION'), `${VERSION}\n`);
    writeFileSync(
      join(out, 'README.txt'),
      `Herdr ${VERSION} (https://github.com/herdrdev/herdr) — Apache License 2.0 (LICENSE).\n` +
        `Cadora가 에이전트 런타임으로 함께 배포해요. 원본 릴리스 파일을 바꾸지 않고 그대로 넣었어요(${t.asset}, SHA-256 ${t.sha256}).\n` +
        (t.zip ? 'THIRD-PARTY-NOTICES: Herdr가 함께 배포하는 Microsoft ConPTY의 라이선스·고지.\n' : ''),
    );
    writeFileSync(join(out, '.source'), stamp);
    rmSync(dest, { recursive: true, force: true });
    mkdirSync(root, { recursive: true });
    renameSync(out, dest);
    console.log(`준비됨: resources/herdr/${key}`);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

const [os, arch] = process.argv.slice(2);
let keys;
if (os) keys = [arch ? `${os}-${arch}` : os];
else if (process.platform === 'win32') keys = ['win-x64'];
else if (process.platform === 'darwin') keys = ['mac-arm64', 'mac-x64'];
else {
  console.log('이 OS용 Herdr는 함께 배포하지 않아요(Windows·macOS만). node-pty로 실행해요.');
  keys = [];
}
for (const k of keys) await fetchTarget(k);
