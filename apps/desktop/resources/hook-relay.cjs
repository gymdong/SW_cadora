'use strict';
/* global require, process, setTimeout, URL */
/* eslint-disable @typescript-eslint/no-require-imports */
// A hook must never block the agent, including when the desktop is unavailable.
const http = require('node:http');
const url = process.env.CADORA_HOOK_URL;
const token = process.env.CADORA_HOOK_TOKEN;
const run = process.env.CADORA_RUN_ID;
const timer = setTimeout(() => process.exit(0), 1500);
timer.unref();
process.on('uncaughtException', () => process.exit(0));
process.on('unhandledRejection', () => process.exit(0));
if (!url || !token || !run) process.exit(0);
let target;
try { target = new URL(url); } catch { process.exit(0); }
if (target.protocol !== 'http:' || target.hostname !== '127.0.0.1' || target.pathname !== '/hooks') process.exit(0);
const request = http.request(target, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Cadora-Token': token, 'X-Cadora-Run': run } }, (response) => { response.resume(); response.on('end', () => process.exit(0)); });
request.on('error', () => process.exit(0));
process.stdin.on('error', () => process.exit(0));
process.stdin.pipe(request);
