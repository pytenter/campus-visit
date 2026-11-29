#!/usr/bin/env node
/**
 * canteen-sim CLI
 * 零依赖静态服务器：托管已构建的 dist/，自动选空闲端口、自动打开浏览器。
 * 用法：
 *   npx canteen-sim            # 启动并自动打开浏览器
 *   npx canteen-sim --port 8080
 *   npx canteen-sim --no-open  # 不自动打开浏览器
 *   npx canteen-sim --host 0.0.0.0
 */
import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { join, normalize, extname, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { platform } from 'node:os';

const root = fileURLToPath(new URL('.', import.meta.url));
const distDir = join(root, '..', 'dist');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.wasm': 'application/wasm',
  '.map': 'application/json',
  '.glb': 'model/gltf-binary',
  '.gltf': 'model/gltf+json',
  '.txt': 'text/plain; charset=utf-8',
};

// ---- 解析命令行参数 ----
const argv = process.argv.slice(2);
function argValue(name, fallback) {
  const i = argv.indexOf(name);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : fallback;
}
const host = argValue('--host', 'localhost');
const wantedPort = Number(argValue('--port', '4173'));
const autoOpen = !argv.includes('--no-open');

// ---- 校验 dist 是否存在 ----
try {
  await stat(join(distDir, 'index.html'));
} catch {
  console.error(
    '\n  ✗ 未找到构建产物 dist/index.html。\n' +
      '    若从源码运行，请先执行 `npm run build` 再启动。\n',
  );
  process.exit(1);
}

// ---- 静态文件请求处理 ----
const server = createServer(async (req, res) => {
  try {
    let urlPath = decodeURIComponent((req.url || '/').split('?')[0]);
    if (urlPath.endsWith('/')) urlPath += 'index.html';

    let filePath = normalize(join(distDir, urlPath));
    // 防止路径穿越
    if (filePath !== distDir && !filePath.startsWith(distDir + sep)) {
      res.writeHead(403);
      res.end('Forbidden');
      return;
    }

    let data;
    try {
      const info = await stat(filePath);
      if (info.isDirectory()) filePath = join(filePath, 'index.html');
      data = await readFile(filePath);
    } catch {
      // SPA 兜底：未命中的路由回退到 index.html
      filePath = join(distDir, 'index.html');
      data = await readFile(filePath);
    }

    res.writeHead(200, {
      'Content-Type': MIME[extname(filePath).toLowerCase()] || 'application/octet-stream',
    });
    res.end(data);
  } catch {
    res.writeHead(500);
    res.end('Internal Server Error');
  }
});

// ---- 打开浏览器（跨平台，失败静默）----
function openBrowser(url) {
  const cmd =
    platform() === 'darwin' ? 'open' : platform() === 'win32' ? 'cmd' : 'xdg-open';
  const args = platform() === 'win32' ? ['/c', 'start', '""', url] : [url];
  try {
    spawn(cmd, args, { stdio: 'ignore', detached: true }).unref();
  } catch {
    /* 打开失败不影响服务运行 */
  }
}

// ---- 启动（端口被占用时自动回退到随机空闲端口）----
function listen(port, isRetry = false) {
  server.once('error', (err) => {
    if (err.code === 'EADDRINUSE' && !isRetry) {
      console.warn(`  ! 端口 ${port} 被占用，改用随机空闲端口...`);
      listen(0, true);
    } else {
      console.error(`  ✗ 启动失败：${err.message}`);
      process.exit(1);
    }
  });
  server.listen(port, host, () => {
    const actual = server.address().port;
    const url = `http://${host}:${actual}/`;
    console.log(
      `\n  🍜 明湖餐厅就餐仿真系统已启动\n\n  ➜  ${url}\n\n  按 Ctrl+C 停止\n`,
    );
    if (autoOpen) openBrowser(url);
  });
}

process.on('SIGINT', () => process.exit(0));
listen(Number.isFinite(wantedPort) ? wantedPort : 4173);
