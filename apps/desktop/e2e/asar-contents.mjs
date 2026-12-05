// app.asar에 들어간 파일 점검(macOS CI용. Windows는 package-check.mjs가 같은 규칙으로 본다).
// 빌드 결과(out/)·package.json·네이티브 의존성만 있어야 한다: 소스·테스트·개발용 파일·소스맵이 없어야 한다.
// 사용: node apps/desktop/e2e/asar-contents.mjs <app.asar 경로>
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const asar = require('@electron/asar');

const archive = process.argv[2];
if (!archive) {
  console.error('사용: node asar-contents.mjs <app.asar 경로>');
  process.exit(2);
}
const files = asar.listPackage(archive, { isPack: false }).map((f) => f.replace(/\\/g, '/').replace(/^\//, ''));
const own = files.filter((f) => !f.startsWith('node_modules/'));
const badOwn = own.filter(
  (f) =>
    /^(src|e2e|dev|resources)\//.test(f) ||
    /\.(test|spec)\.|\.map$|(^|\/)\.env|tsconfig|\.ts$/.test(f) ||
    !(f.startsWith('out/') || f === 'package.json' || !f.includes('.')),
);
// 범위 폴더 자체(node_modules/@parcel)는 모듈이 아니라서 뺀다.
const modules = [
  ...new Set(
    files
      .filter((f) => f.startsWith('node_modules/') && !/^node_modules\/@[^/]+$/.test(f))
      .map((f) => f.split('/').slice(0, f.startsWith('node_modules/@') ? 3 : 2).join('/')),
  ),
];
const badModules = modules.filter(
  (m) =>
    !/^node_modules\/(node-pty|node-addon-api|@parcel\/watcher(-[a-z0-9-]+)?|detect-libc|is-glob|is-extglob|micromatch|braces|fill-range|to-regex-range|is-number|picomatch|node-gyp-build)$/.test(
      m,
    ),
);
console.log(`app.asar: 앱 파일 ${own.length}개, 모듈 ${modules.length}개 (${modules.join(', ')})`);
if (badOwn.length || badModules.length) {
  console.error('FAIL app.asar에 들어가면 안 되는 파일:');
  for (const f of [...badOwn.slice(0, 30), ...badModules]) console.error(`  ${f}`);
  process.exit(1);
}
console.log('PASS app.asar에는 빌드 결과(out/)·package.json·네이티브 의존성만');
