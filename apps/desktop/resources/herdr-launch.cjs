// Herdr 서버를 Cadora와 떨어진 프로세스로 띄운다(Windows, src/main/herdr.ts).
// Cadora는 이 스크립트를 node-pty로 실행한다. node-pty는 핸들을 물려주지 않고 프로세스를 만들어서(bInheritHandles=false)
// 오래 도는 Herdr 서버가 Cadora의 소켓·파일 핸들을 갖지 않는다(Cadora를 닫으면 그 포트·파일이 바로 풀린다).
// 이 스크립트는 서버를 분리(콘솔 없음)해 띄우고 바로 끝난다: pty가 닫혀도 서버는 계속 돈다.
// 사용: <Cadora 실행 파일, ELECTRON_RUN_AS_NODE=1> herdr-launch.cjs <herdr 실행 파일> <인자...>
'use strict';
const { spawn } = require('node:child_process');

const [file, ...args] = process.argv.slice(2);
if (!file) process.exit(2);
// 서버(와 그 안의 에이전트)에는 Cadora 내장 Node로 돌라는 표시를 넘기지 않는다.
const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
let child;
try {
  child = spawn(file, args, { env, detached: true, stdio: 'ignore', windowsHide: true });
} catch {
  process.exit(1);
}
child.once('error', () => process.exit(1));
child.once('spawn', () => {
  child.unref();
  process.exit(0);
});
