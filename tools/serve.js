/* 本地开发服务器：仅监听本机，不需要安装依赖。
 * node tools/serve.js [端口]，默认 8080，也可设置 PORT 环境变量。 */
'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = fs.realpathSync(path.resolve(__dirname, '..'));
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8'
};

function insideRoot(filename) {
  const relative = path.relative(ROOT, filename);
  return relative === '' || (!path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep));
}

function reply(res, code, message, head) {
  res.writeHead(code, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(head ? undefined : message);
}

function createServer() {
  return http.createServer(async function (req, res) {
    const head = req.method === 'HEAD';
    if (req.method !== 'GET' && !head) {
      res.setHeader('Allow', 'GET, HEAD');
      reply(res, 405, 'Method not allowed', false);
      return;
    }

    let pathname;
    try {
      pathname = decodeURIComponent((req.url || '/').split(/[?#]/, 1)[0]).replace(/\\/g, '/');
    } catch (err) {
      reply(res, 400, 'Invalid URL encoding', head);
      return;
    }
    if (pathname.includes('\0')) {
      reply(res, 400, 'Invalid path', head);
      return;
    }
    // 先检查原始路径，避免 URL 规范化把 .. 吞掉；反斜线在 Windows 也是分隔符。
    if (pathname.split('/').includes('..')) {
      reply(res, 403, 'Forbidden', head);
      return;
    }

    let filename = path.resolve(ROOT, '.' + (pathname.startsWith('/') ? pathname : '/' + pathname));
    if (!insideRoot(filename)) {
      reply(res, 403, 'Forbidden', head);
      return;
    }
    try {
      let stat = await fs.promises.stat(filename);
      if (stat.isDirectory()) {
        filename = path.join(filename, 'index.html');
        stat = await fs.promises.stat(filename);
      }
      if (!stat.isFile()) {
        reply(res, 404, 'Not found', head);
        return;
      }
      // 符号链接也不能把项目外的文件映射进来。
      const real = await fs.promises.realpath(filename);
      if (!insideRoot(real)) {
        reply(res, 403, 'Forbidden', head);
        return;
      }
      res.writeHead(200, {
        'Content-Type': MIME[path.extname(real).toLowerCase()] || 'application/octet-stream',
        'Content-Length': stat.size,
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff'
      });
      if (head) { res.end(); return; }
      const stream = fs.createReadStream(real);
      stream.on('error', function () { res.destroy(); });
      stream.pipe(res);
    } catch (err) {
      const missing = err.code === 'ENOENT' || err.code === 'ENOTDIR';
      reply(res, missing ? 404 : 500, missing ? 'Not found' : 'Unable to read file', head);
    }
  });
}

if (require.main === module) {
  const rawPort = process.argv[2] || process.env.PORT || '8080';
  const port = Number(rawPort);
  if (!/^\d+$/.test(rawPort) || !Number.isInteger(port) || port < 0 || port > 65535) {
    console.error('端口必须是 0～65535 的整数，例如：node tools/serve.js 8081');
    process.exitCode = 1;
  } else {
    const server = createServer();
    server.on('error', function (err) {
      console.error(err.code === 'EADDRINUSE' ? '端口已占用，请换一个端口，例如：node tools/serve.js 8081' : '启动失败：' + err.message);
      process.exitCode = 1;
    });
    server.listen(port, '127.0.0.1', function () {
      console.log('合成大扎啤：http://127.0.0.1:' + server.address().port + '/');
      console.log('按 Ctrl+C 停止服务');
    });
  }
}

module.exports = { createServer: createServer };
