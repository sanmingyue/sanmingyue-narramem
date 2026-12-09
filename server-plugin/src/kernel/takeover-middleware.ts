import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express, { type Express, type Request, type Response, type NextFunction } from 'express';
import { getGlobalKernelRoot } from './paths.js';

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
// dist/kernel/takeover-middleware.js -> ../../web-dist
const DEFAULT_WEB_DIST = path.resolve(THIS_DIR, '..', '..', 'web-dist');

export interface TakeoverMiddlewareOptions {
  webDistDir?: string;
  stPublicDir?: string;
  dataRoot?: string;
  shouldRedirectToLogin?: (req: Request) => boolean;
}

function readTakeoverEnabledSync(dataRoot?: string): boolean {
  try {
    const statePath = path.join(getGlobalKernelRoot(dataRoot), 'takeover.json');
    if (!fs.existsSync(statePath)) return false;
    const raw = JSON.parse(fs.readFileSync(statePath, 'utf8')) as { enabled?: boolean };
    return Boolean(raw.enabled);
  } catch {
    return false;
  }
}

/**
 * 供单针锚点调用的 Express 根路径接管挂载器：
 * - 挂载 /narramem-assets 静态资源；
 * - 永久挂载 /classic 逃生舱直达原版 ST index.html；
 * - 拦截 GET / ：若接管开启且不含 ?native=1 / ?classic=1 且前端产物存在，返回叙忆纯净 SPA，否则 next() 放行原版 ST。
 */
export function attachNarramemTakeover(app: Express, opts: TakeoverMiddlewareOptions = {}): void {
  const webDist = opts.webDistDir ? path.resolve(opts.webDistDir) : DEFAULT_WEB_DIST;
  const stPublicDir = opts.stPublicDir
    ? path.resolve(opts.stPublicDir)
    : path.join(process.cwd(), 'public');
  const checkLogin = opts.shouldRedirectToLogin;

  // 1. 叙忆前端静态资源
  app.use(
    '/narramem-assets',
    express.static(webDist, {
      etag: true,
      setHeaders: (res, filePath) => {
        if (filePath.endsWith('.html')) {
          res.setHeader('Cache-Control', 'no-store');
        }
      },
    }),
  );

  // 2. 永久逃生舱 /classic：无论接管开关如何，始终进入原版 SillyTavern
  app.get('/classic', (req: Request, res: Response) => {
    if (checkLogin && checkLogin(req)) {
      return res.redirect('/login');
    }
    return res.sendFile('index.html', { root: stPublicDir });
  });

  // 3. 根路径 GET / 接管
  app.get('/', (req: Request, res: Response, next: NextFunction) => {
    // 紧急逃生参数：?native=1 或 ?classic=1 强制进入原版 ST
    if (req.query.native === '1' || req.query.classic === '1') {
      return next();
    }
    if (!readTakeoverEnabledSync(opts.dataRoot)) {
      return next();
    }
    if (checkLogin && checkLogin(req)) {
      const qs = req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : '';
      return res.redirect(`/login${qs}`);
    }
    const indexHtml = path.join(webDist, 'index.html');
    if (!fs.existsSync(indexHtml)) {
      // 前端尚未构建时安全退回原版 ST，绝不白屏
      return next();
    }
    res.setHeader('Cache-Control', 'no-store');
    return res.sendFile(indexHtml);
  });
}
