'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');

function loadPlaywright() {
  const errors = [];
  const attempts = [
    () => require('playwright-core'),
    () => require('playwright'),
    () => process.env.PLAYWRIGHT_CORE_PATH && require(path.resolve(process.env.PLAYWRIGHT_CORE_PATH)),
    () => {
      const base = path.join(os.homedir(), '.workbuddy', 'binaries', 'node', 'versions');
      if (!fs.existsSync(base)) return null;
      for (const v of fs.readdirSync(base).sort()) {
        const p = path.join(base, v, 'node_modules', '@playwright', 'cli', 'node_modules', 'playwright-core');
        if (fs.existsSync(p)) return require(p);
      }
      return null;
    }
  ];
  for (const attempt of attempts) {
    try {
      const mod = attempt();
      if (mod && mod.chromium) return mod;
    } catch (e) {
      errors.push(String(e.message).split('\n')[0]);
    }
  }
  throw new Error('找不到 playwright-core。请执行 `npm i -g playwright-core`，或设置环境变量 PLAYWRIGHT_CORE_PATH 指向该模块目录。\n' + errors.join('\n'));
}

function findChrome() {
  const candidates = [
    process.env.CHROME_PATH,
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
    path.join(os.homedir(), 'AppData/Local/Google/Chrome/Application/chrome.exe'),
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser'
  ].filter(Boolean);
  return candidates.find(p => fs.existsSync(p)) || null;
}

function arg(name, def) {
  const hit = process.argv.find(a => a.startsWith('--' + name + '='));
  return hit ? hit.split('=').slice(1).join('=') : def;
}

function has(name) {
  return process.argv.includes('--' + name);
}

function positional() {
  return process.argv.slice(2).filter(a => !a.startsWith('--'));
}

function makeLogger(tag) {
  return m => console.log('[' + tag + '] ' + m);
}

module.exports = { fs, os, path, loadPlaywright, findChrome, arg, has, positional, makeLogger };
