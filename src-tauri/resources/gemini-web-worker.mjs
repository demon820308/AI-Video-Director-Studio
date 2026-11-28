// Standalone Node (>=22) / Bun worker for Gemini Web (gemini.google.com) image generation via CDP.
// Subcommands:
//   status   --profile-dir <dir> [--refresh]
//   login    --profile-dir <dir>
//   generate --profile-dir <dir> --download-dir <dir> --output-dir <dir> --prompt <text> [--ratio <r>] [--name <base>] [--ref <path>]...

import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { extname, join, resolve } from 'node:path';

const GEMINI_URL = 'https://gemini.google.com/app';
const LOGIN_URL =
  'https://accounts.google.com/ServiceLogin?continue=https%3A%2F%2Fgemini.google.com%2Fapp';

const TEXTBOX_SEL =
  'rich-textarea div[contenteditable="true"], div[contenteditable="true"][role="textbox"], [role="textbox"]';
const COMPOSER_ROOT_SEL =
  'input-area-v2, .input-area-container, .input-area, chat-window-content, main';
const SIDEBAR_EXCLUDE_SEL =
  'bard-sidenav, sidenav, conversations-list, .conversations-container, .side-nav';
const SEND_BTN_SELECTORS = [
  'button.send-button',
  'button[aria-label="Send message"]',
  'button[aria-label="发送"]',
  'button[aria-label*="Send"]',
  'button[aria-label*="发送"]',
];
const STOP_BTN_SELECTORS = [
  'button[aria-label="Stop response"]',
  'button[aria-label="停止回答"]',
  'button[aria-label*="Stop"]',
  'button[aria-label*="停止"]',
];
const DOWNLOAD_BTN_SEL =
  'button[aria-label*="Download full size"], button[aria-label*="下载完整尺寸"], button[aria-label*="Download"], button[aria-label*="下载"], button[mattooltip*="Download"], button[mattooltip*="下载"], [data-test-id*="download"]';
const UPLOAD_TRIGGER_SELECTORS = [
  'button[aria-label*="上传和工具"]',
  'button[aria-label*="Open upload file menu"]',
  'button[aria-label*="Upload file"]',
  'button[aria-label*="Upload image"]',
  'button[aria-label*="Add file"]',
  'button[aria-label*="上传文件"]',
  'button[aria-label*="上传图片"]',
  'button.upload-card-button',
];
const IMAGE_TOOL_CHIP_SEL =
  'button[aria-label*="取消选择“图片”"], button[aria-label*="Deselect"], button[aria-label*="Remove image"]';
const IMAGE_TOOL_MENU_RE_SRC = '(制作图片|生成图片|Create images?|Generate images?)';
const IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp']);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function buildScopedSelectorEval(selectors) {
  return `((sels, tbSel, rootSel, sideSel) => {
    const tb = document.querySelector(tbSel);
    const root = (tb && tb.closest(rootSel)) || document;
    const pick = (scope) => {
      for (const s of sels) {
        const list = Array.from(scope.querySelectorAll(s));
        for (const el of list) {
          if (el.closest(sideSel)) continue;
          const r = el.getBoundingClientRect();
          if (r.width > 0 && r.height > 0) return el;
        }
      }
      return null;
    };
    return pick(root) || pick(document);
  })(${JSON.stringify(selectors)}, ${JSON.stringify(TEXTBOX_SEL)}, ${JSON.stringify(COMPOSER_ROOT_SEL)}, ${JSON.stringify(SIDEBAR_EXCLUDE_SEL)})`;
}

function resolveBrowserBin() {
  const platform = process.platform;
  const env = process.env;
  const candidates = [];
  if (platform === 'win32') {
    const pf = env['ProgramFiles'] || 'C:\\Program Files';
    const pf86 = env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
    const localApp = env['LOCALAPPDATA'] || '';
    candidates.push(
      { path: join(pf, 'Google', 'Chrome', 'Application', 'chrome.exe'), name: 'Google Chrome' },
      { path: join(pf86, 'Google', 'Chrome', 'Application', 'chrome.exe'), name: 'Google Chrome' },
      ...(localApp
        ? [{ path: join(localApp, 'Google', 'Chrome', 'Application', 'chrome.exe'), name: 'Google Chrome' }]
        : []),
      { path: join(pf86, 'Microsoft', 'Edge', 'Application', 'msedge.exe'), name: 'Microsoft Edge' },
      { path: join(pf, 'Microsoft', 'Edge', 'Application', 'msedge.exe'), name: 'Microsoft Edge' },
      ...(localApp
        ? [{ path: join(localApp, 'Microsoft', 'Edge', 'Application', 'msedge.exe'), name: 'Microsoft Edge' }]
        : []),
    );
  } else if (platform === 'darwin') {
    candidates.push(
      { path: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', name: 'Google Chrome' },
      { path: '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge', name: 'Microsoft Edge' },
    );
  } else {
    candidates.push(
      { path: '/usr/bin/google-chrome', name: 'Google Chrome' },
      { path: '/usr/bin/chromium', name: 'Chromium' },
      { path: '/usr/bin/microsoft-edge', name: 'Microsoft Edge' },
    );
  }
  return candidates.find((c) => c.path && existsSync(c.path)) || null;
}

function hasSavedProfileCookies(profileDir) {
  return (
    existsSync(join(profileDir, 'Default', 'Cookies')) ||
    existsSync(join(profileDir, 'Default', 'Network', 'Cookies'))
  );
}

class CdpSession {
  constructor(ws) {
    this.ws = ws;
    this.nextId = 1;
    this.pending = new Map();
    this.eventListeners = new Set();
    ws.addEventListener('message', (ev) => {
      try {
        const msg = JSON.parse(String(ev.data));
        if (typeof msg.id === 'number') {
          const item = this.pending.get(msg.id);
          if (item) {
            clearTimeout(item.timer);
            this.pending.delete(msg.id);
            if (msg.error) item.reject(new Error(msg.error.message || 'CDP error'));
            else item.resolve(msg.result);
          }
        } else if (typeof msg.method === 'string') {
          for (const fn of this.eventListeners) fn(msg.method, msg.params || {});
        }
      } catch {
        // ignore malformed CDP message
      }
    });
    ws.addEventListener('close', () => {
      for (const [, item] of this.pending) {
        clearTimeout(item.timer);
        item.reject(new Error('浏览器连接已断开'));
      }
      this.pending.clear();
      this.eventListeners.clear();
    });
  }

  onEvent(fn) {
    this.eventListeners.add(fn);
    return () => this.eventListeners.delete(fn);
  }

  static async connect(wsUrl, timeoutMs = 10_000) {
    const ws = new WebSocket(wsUrl);
    await new Promise((resolvePromise, rejectPromise) => {
      const timer = setTimeout(() => rejectPromise(new Error('连接浏览器调试端口超时')), timeoutMs);
      ws.addEventListener(
        'open',
        () => {
          clearTimeout(timer);
          resolvePromise();
        },
        { once: true },
      );
      ws.addEventListener(
        'error',
        () => {
          clearTimeout(timer);
          rejectPromise(new Error('无法连接浏览器调试端口'));
        },
        { once: true },
      );
    });
    return new CdpSession(ws);
  }

  send(method, params = {}, timeoutMs = 30_000) {
    const id = this.nextId++;
    return new Promise((resolvePromise, rejectPromise) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        rejectPromise(new Error(`CDP 调用超时: ${method}`));
      }, timeoutMs);
      this.pending.set(id, { resolve: resolvePromise, reject: rejectPromise, timer });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async evalJs(expression, timeoutMs = 30_000) {
    const res = await this.send(
      'Runtime.evaluate',
      { expression, returnByValue: true, awaitPromise: true },
      timeoutMs,
    );
    if (res.exceptionDetails) {
      throw new Error(
        res.exceptionDetails.exception?.description ||
          res.exceptionDetails.text ||
          '页面脚本执行异常',
      );
    }
    return res.result?.value;
  }

  close() {
    try {
      this.ws.close();
    } catch {
      // ignore
    }
  }
}

async function spawnCdpBrowser({ browserPath, profileDir, headless, startUrl }) {
  mkdirSync(profileDir, { recursive: true });
  const args = [
    ...(headless ? ['--headless=new'] : []),
    '--remote-debugging-port=0',
    `--user-data-dir=${profileDir}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-blink-features=AutomationControlled',
    '--window-size=1280,900',
    startUrl,
  ];
  const proc = spawn(browserPath, args, {
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: headless,
  });

  const browserWsUrl = await new Promise((resolvePromise, rejectPromise) => {
    let buf = '';
    const timer = setTimeout(() => {
      try { proc.kill(); } catch {}
      rejectPromise(new Error(`启动浏览器调试端口超时：${buf.slice(-300)}`));
    }, 15_000);
    proc.stderr?.on('data', (d) => {
      buf += d.toString('utf8');
      const m = buf.match(/DevTools listening on (ws:\/\/[^\s]+)/);
      if (m?.[1]) {
        clearTimeout(timer);
        resolvePromise(m[1]);
      }
    });
    proc.on('error', (err) => {
      clearTimeout(timer);
      rejectPromise(err);
    });
    proc.on('exit', (code) => {
      clearTimeout(timer);
      rejectPromise(new Error(`浏览器意外退出（code=${code}）：${buf.slice(-300)}`));
    });
  });

  const port = new URL(browserWsUrl).port;
  const close = async () => {
    if (proc.exitCode === null && !proc.killed) {
      try { proc.kill(); } catch {}
      await new Promise((r) => {
        const t = setTimeout(r, 1500);
        proc.once('exit', () => {
          clearTimeout(t);
          r();
        });
      });
    }
  };
  return { proc, browserWsUrl, port, close };
}

async function getPageWsUrl(port, timeoutMs = 10_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
      const page =
        targets.find(
          (t) => t.type === 'page' && t.webSocketDebuggerUrl && !t.url?.startsWith('devtools://'),
        ) || targets.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
      if (page?.webSocketDebuggerUrl) return page.webSocketDebuggerUrl;
    } catch {
      // retry
    }
    await sleep(200);
  }
  throw new Error('未找到可用的浏览器标签页');
}

async function checkPageState(pageCdp) {
  return pageCdp.evalJs(`(() => {
    const url = location.href;
    const readyState = document.readyState;
    const tb = document.querySelector(${JSON.stringify(TEXTBOX_SEL)});
    const hasTextbox = !!(tb && tb.getBoundingClientRect().width > 0);
    const hasServiceLogin = !!document.querySelector('a[href*="accounts.google.com/ServiceLogin"]');
    const btns = Array.from(document.querySelectorAll('a, button'));
    const hasSignInBtn = btns.some(el => {
      const r = el.getBoundingClientRect();
      return r.width > 0 && /^(Sign in|登录)$/i.test((el.textContent || '').trim());
    });
    return { url, readyState, hasTextbox, hasSignIn: hasServiceLogin || hasSignInBtn };
  })()`);
}

function findDownloadedFile(dir) {
  try {
    for (const entry of readdirSync(dir)) {
      if (entry.endsWith('.crdownload') || entry.endsWith('.tmp')) continue;
      const full = join(dir, entry);
      const st = statSync(full);
      if (st.isFile() && st.size > 1024 && IMAGE_EXTS.has(extname(entry).toLowerCase())) {
        return full;
      }
    }
  } catch {
    // ignore
  }
  return null;
}

async function cmdStatus({ profileDir, refresh }) {
  const browser = resolveBrowserBin();
  const hasCookies = hasSavedProfileCookies(profileDir);
  if (!browser) {
    return {
      browserFound: false,
      browserName: null,
      browserPath: null,
      loggedIn: false,
      lastError: '未检测到本机 Chrome 或 Microsoft Edge',
    };
  }
  if (!hasCookies) {
    return {
      browserFound: true,
      browserName: browser.name,
      browserPath: browser.path,
      loggedIn: false,
      lastError: '尚未登录 Google 账号',
    };
  }
  if (!refresh) {
    return {
      browserFound: true,
      browserName: browser.name,
      browserPath: browser.path,
      loggedIn: true,
      lastError: null,
    };
  }

  const launched = await spawnCdpBrowser({
    browserPath: browser.path,
    profileDir,
    headless: true,
    startUrl: GEMINI_URL,
  });
  let pageCdp = null;
  try {
    const wsUrl = await getPageWsUrl(launched.port);
    pageCdp = await CdpSession.connect(wsUrl);
    const deadline = Date.now() + 12_000;
    while (Date.now() < deadline) {
      const st = await checkPageState(pageCdp).catch(() => null);
      if (st) {
        if (st.url.toLowerCase().includes('accounts.google.com')) {
          return { browserFound: true, browserName: browser.name, browserPath: browser.path, loggedIn: false, lastError: '登录态已失效，请重新登录' };
        }
        if (st.hasSignIn) {
          return { browserFound: true, browserName: browser.name, browserPath: browser.path, loggedIn: false, lastError: '尚未登录 Google 账号' };
        }
        if (st.readyState === 'complete' && st.hasTextbox) {
          return { browserFound: true, browserName: browser.name, browserPath: browser.path, loggedIn: true, lastError: null };
        }
      }
      await sleep(500);
    }
    return { browserFound: true, browserName: browser.name, browserPath: browser.path, loggedIn: false, lastError: '检测 Gemini 网页超时，可能需要重新登录或过验证' };
  } finally {
    pageCdp?.close();
    await launched.close();
  }
}

async function cmdLogin({ profileDir }) {
  const browser = resolveBrowserBin();
  if (!browser) {
    return { ok: false, loggedIn: false, message: '未检测到 Google Chrome 或 Microsoft Edge，请先安装其中之一' };
  }
  const launched = await spawnCdpBrowser({
    browserPath: browser.path,
    profileDir,
    headless: false,
    startUrl: LOGIN_URL,
  });
  let pageCdp = null;
  let loggedIn = false;
  try {
    const wsUrl = await getPageWsUrl(launched.port, 15_000);
    pageCdp = await CdpSession.connect(wsUrl);
    let stableCount = 0;
    while (launched.proc.exitCode === null && !launched.proc.killed) {
      const st = await checkPageState(pageCdp).catch(() => null);
      const isLoggedInPage =
        st &&
        st.readyState === 'complete' &&
        st.url.toLowerCase().startsWith('https://gemini.google.com') &&
        !st.url.toLowerCase().includes('accounts.google.com') &&
        !st.hasSignIn &&
        st.hasTextbox;
      if (isLoggedInPage) {
        stableCount += 1;
        if (stableCount >= 2) {
          loggedIn = true;
          await sleep(600);
          break;
        }
      } else {
        stableCount = 0;
      }
      await sleep(1000);
    }
  } catch {
    // user closed window manually
  } finally {
    pageCdp?.close();
    await launched.close();
  }
  return {
    ok: loggedIn,
    loggedIn,
    message: loggedIn
      ? `已完成 ${browser.name} Gemini 网页登录并保存状态`
      : '登录窗口已关闭，未检测到登录完成状态',
  };
}

async function cmdGenerate({ profileDir, downloadDir, outputDir, prompt, ratio, name, refs }) {
  const browser = resolveBrowserBin();
  if (!browser) {
    throw new Error('未检测到本机 Chrome 或 Microsoft Edge，无法使用 Gemini 网页生图');
  }
  const safeRatio = ratio && ratio.trim() ? ratio.trim() : '16:9';
  const safeBase = (name || 'gweb').replace(/[^a-zA-Z0-9_-]+/g, '_').slice(0, 48) || 'gweb';
  const runDlDir = resolve(downloadDir, randomUUID());
  const launched = await spawnCdpBrowser({
    browserPath: browser.path,
    profileDir,
    headless: true,
    startUrl: GEMINI_URL,
  });

  let browserCdp = null;
  let pageCdp = null;
  try {
    mkdirSync(runDlDir, { recursive: true });
    browserCdp = await CdpSession.connect(launched.browserWsUrl);
    await browserCdp
      .send('Browser.setDownloadBehavior', {
        behavior: 'allow',
        downloadPath: runDlDir,
        eventsEnabled: false,
      })
      .catch(() => {});

    const wsUrl = await getPageWsUrl(launched.port);
    pageCdp = await CdpSession.connect(wsUrl);
    await pageCdp.send('Page.enable');
    await pageCdp.send('DOM.enable');
    await pageCdp.send('Network.enable');

    const imageRequests = new Map();
    pageCdp.onEvent((method, params) => {
      if (method !== 'Network.responseReceived') return;
      const requestId = typeof params.requestId === 'string' ? params.requestId : '';
      const resp = params.response;
      if (requestId && resp?.url && resp.mimeType?.startsWith('image/')) {
        imageRequests.set(resp.url, { requestId, mimeType: resp.mimeType });
      }
    });

    // 1. Wait for textbox
    let ready = false;
    const loginDeadline = Date.now() + 15_000;
    while (Date.now() < loginDeadline) {
      const st = await checkPageState(pageCdp).catch(() => null);
      if (st) {
        if (st.url.toLowerCase().includes('accounts.google.com') || st.hasSignIn) {
          throw new Error('Gemini 网页登录态已失效，请在设置页重新登录');
        }
        if (st.readyState === 'complete' && st.hasTextbox) {
          ready = true;
          break;
        }
      }
      await sleep(500);
    }
    if (!ready) {
      throw new Error('未检测到 Gemini 对话输入框（可能触发人机验证或网络超时）');
    }

    // 2. Enable image generation tool chip
    const triggerFinder = buildScopedSelectorEval(UPLOAD_TRIGGER_SELECTORS);
    const imageToolActive = await pageCdp
      .evalJs(`(() => {
        const tb = document.querySelector(${JSON.stringify(TEXTBOX_SEL)});
        const root = (tb && tb.closest(${JSON.stringify(COMPOSER_ROOT_SEL)})) || document;
        return !!root.querySelector(${JSON.stringify(IMAGE_TOOL_CHIP_SEL)});
      })()`)
      .catch(() => false);
    if (!imageToolActive) {
      const opened = await pageCdp
        .evalJs(`(() => { const btn = ${triggerFinder}; if (btn) { btn.click(); return true; } return false; })()`)
        .catch(() => false);
      if (opened) {
        let toolState = 'missing';
        const menuDeadline = Date.now() + 2_000;
        while (Date.now() < menuDeadline) {
          toolState = await pageCdp
            .evalJs(`(() => {
              const re = new RegExp(${JSON.stringify(IMAGE_TOOL_MENU_RE_SRC)}, 'i');
              const items = Array.from(document.querySelectorAll('[role="menuitemcheckbox"], [role="menuitem"], .cdk-overlay-container button'));
              const target = items.find(el => re.test((el.textContent || '').trim()));
              if (!target) return 'missing';
              if (target.getAttribute('aria-checked') === 'true') return 'already';
              target.click();
              return 'clicked';
            })()`)
            .catch(() => 'missing');
          if (toolState !== 'missing') break;
          await sleep(200);
        }
        if (toolState === 'already' || toolState === 'missing') {
          const menuOpen = await pageCdp
            .evalJs("!!document.querySelector('.cdk-overlay-container [role=\"menu\"]')")
            .catch(() => false);
          if (menuOpen) {
            await pageCdp
              .send('Input.dispatchKeyEvent', {
                type: 'keyDown',
                key: 'Escape',
                code: 'Escape',
                windowsVirtualKeyCode: 27,
              })
              .catch(() => {});
          }
        }
        await sleep(300);
      }
    }

    // 3. Upload reference images if provided
    if (refs.length > 0) {
      const uploadAttempt = async () => {
        const doc = await pageCdp.send('DOM.getDocument');
        for (const sel of ['input[type="file"][accept*="image"]', 'input[type="file"]']) {
          const q = await pageCdp
            .send('DOM.querySelector', { nodeId: doc.root.nodeId, selector: sel })
            .catch(() => ({ nodeId: 0 }));
          if (q.nodeId > 0) return q.nodeId;
        }
        return null;
      };
      let fileInputNodeId = await uploadAttempt();
      if (!fileInputNodeId) {
        for (let attempt = 0; attempt < 2 && !fileInputNodeId; attempt += 1) {
          await pageCdp.evalJs(`(() => { const btn = ${triggerFinder}; if (btn) { btn.click(); return true; } return false; })()`);
          const waitEnd = Date.now() + 2_500;
          while (Date.now() < waitEnd) {
            await sleep(350);
            fileInputNodeId = await uploadAttempt();
            if (fileInputNodeId) break;
          }
        }
      }
      if (!fileInputNodeId) {
        throw new Error('Gemini 网页端当前页面未找到图片上传入口，暂无法携带参考图生成');
      }
      await pageCdp.send('DOM.setFileInputFiles', { nodeId: fileInputNodeId, files: refs });
      const attachDeadline = Date.now() + 20_000;
      let lastAttach = { attached: 0, spinners: 0 };
      while (Date.now() < attachDeadline) {
        lastAttach = await pageCdp
          .evalJs(`(() => {
            const tb = document.querySelector(${JSON.stringify(TEXTBOX_SEL)});
            const root = (tb && tb.closest(${JSON.stringify(COMPOSER_ROOT_SEL)})) || document;
            const attached = root.querySelectorAll('gem-media-attachment, uploader-file-preview, user-query-file-preview').length;
            const spinners = root.querySelectorAll('mat-spinner, mat-progress-spinner, [role="progressbar"]').length;
            return { attached, spinners };
          })()`)
          .catch(() => ({ attached: 0, spinners: 1 }));
        if (lastAttach.attached >= refs.length && lastAttach.spinners === 0) break;
        await sleep(350);
      }
      if (lastAttach.attached < refs.length || lastAttach.spinners > 0) {
        throw new Error('Gemini 网页参考图上传未完成或超时，请稍后重试');
      }
      await sleep(350);
      const menuOpen = await pageCdp
        .evalJs("!!document.querySelector('.cdk-overlay-container [role=\"menu\"]')")
        .catch(() => false);
      if (menuOpen) {
        await pageCdp
          .send('Input.dispatchKeyEvent', {
            type: 'keyDown',
            key: 'Escape',
            code: 'Escape',
            windowsVirtualKeyCode: 27,
          })
          .catch(() => {});
        await sleep(200);
      }
    }

    // 4. Snapshot existing images & inject prompt
    const EXCLUDED_ANCESTOR_SEL =
      'user-query, user-query-content, user-query-file-preview, user-query-file-carousel, gem-media-attachment, .user-query-container, .file-preview-container, .hidden-content-image-cache, sidenav-mavatar-footer';
    const MODEL_CONTAINER_SEL =
      'model-response, generated-image, .response-container, message-content';

    const beforeState = await pageCdp.evalJs(`(() => {
      const srcs = Array.from(document.querySelectorAll('img'))
        .filter(i => !i.closest(${JSON.stringify(EXCLUDED_ANCESTOR_SEL)}) && i.complete && i.naturalWidth >= 256 && i.naturalHeight >= 256)
        .map(i => i.currentSrc || i.src || '');
      return { srcs, respCount: document.querySelectorAll('model-response').length };
    })()`);
    const beforeSrcs = new Set(beforeState.srcs);

    const finalPrompt = /(?:image|draw|generate|picture|画|生成.*图|绘制)/i.test(prompt)
      ? `${prompt.trim()}\n（画面比例 ${safeRatio}）`
      : `请直接生成图片（画面比例 ${safeRatio}）：${prompt.trim()}`;

    await pageCdp.evalJs(`(() => {
      const tb = document.querySelector(${JSON.stringify(TEXTBOX_SEL)});
      if (!tb) throw new Error('textbox missing');
      tb.focus();
    })()`);
    await pageCdp.send('Input.insertText', { text: finalPrompt });
    await sleep(250);

    const sendFinder = buildScopedSelectorEval(SEND_BTN_SELECTORS);
    const clickedSend = await pageCdp.evalJs(`(() => {
      const btn = ${sendFinder};
      if (btn && !btn.disabled) { btn.click(); return true; }
      return false;
    })()`);
    if (!clickedSend) {
      await pageCdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
      await pageCdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
    }

    // 5. Wait for generated image
    let targetSrc = null;
    let textOnlyPolls = 0;
    let lastModelText = '';
    const genDeadline = Date.now() + 120_000;
    while (Date.now() < genDeadline) {
      const stopFinder = buildScopedSelectorEval(STOP_BTN_SELECTORS);
      const poll = await pageCdp.evalJs(`(() => {
        const stopVisible = !!${stopFinder};
        const srcs = Array.from(document.querySelectorAll('img'))
          .filter(i => {
            if (i.closest(${JSON.stringify(EXCLUDED_ANCESTOR_SEL)})) return false;
            if (!i.closest(${JSON.stringify(MODEL_CONTAINER_SEL)})) return false;
            const s = i.currentSrc || i.src || '';
            return s && !s.includes('/a/') && i.complete && i.naturalWidth >= 256 && i.naturalHeight >= 256;
          })
          .map(i => i.currentSrc || i.src || '');
        const resps = document.querySelectorAll('model-response');
        const lastResp = resps[resps.length - 1];
        const hasPendingImage = !!lastResp && (
          !!lastResp.querySelector('generated-image, single-image, .generated-image, .loader, mat-spinner, mat-progress-spinner, [role="progressbar"]') ||
          Array.from(lastResp.querySelectorAll('img')).some(i => {
            if (i.closest(${JSON.stringify(EXCLUDED_ANCESTOR_SEL)})) return false;
            const s = i.currentSrc || i.src || '';
            return !s.includes('/a/') && (!i.complete || i.naturalWidth === 0);
          })
        );
        const contentEl = lastResp?.querySelector('message-content, .markdown, .model-response-text');
        const rawText = ((contentEl || lastResp)?.textContent || '').trim();
        const modelText = rawText.replace(/^Gemini\\s*(?:说|said)\\s*/i, '').trim();
        return { url: location.href, stopVisible, srcs, respCount: resps.length, modelText, hasPendingImage };
      })()`);

      if (poll.url.toLowerCase().includes('accounts.google.com')) {
        throw new Error('Gemini 网页登录态已失效，请在设置页重新登录');
      }
      const fresh = poll.srcs.filter((s) => !beforeSrcs.has(s));
      if (fresh.length > 0 && !poll.stopVisible) {
        targetSrc = fresh[fresh.length - 1] ?? null;
        break;
      }
      if (
        fresh.length === 0 &&
        !poll.hasPendingImage &&
        poll.respCount > beforeState.respCount &&
        !poll.stopVisible &&
        poll.modelText.length > 0
      ) {
        lastModelText = poll.modelText;
        textOnlyPolls += 1;
        if (textOnlyPolls >= 4) {
          throw new Error(`Gemini 网页未返回图片，回复：${lastModelText.slice(0, 160)}`);
        }
      } else {
        textOnlyPolls = 0;
      }
      await sleep(1000);
    }

    if (!targetSrc) {
      throw new Error(
        lastModelText
          ? `Gemini 网页未返回图片，回复：${lastModelText.slice(0, 160)}`
          : '等待 Gemini 网页生图超时或未返回图片',
      );
    }

    // 6. Download full-res image or fallback to CDP network / blob / cookie fetch
    mkdirSync(outputDir, { recursive: true });
    const imgRect = await pageCdp.evalJs(`(() => {
      const imgs = Array.from(document.querySelectorAll('img')).filter(i => (i.currentSrc || i.src) === ${JSON.stringify(targetSrc)});
      const target = imgs[imgs.length - 1];
      if (!target) return null;
      target.scrollIntoView({ block: 'center' });
      const r = target.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    })()`);
    if (imgRect) {
      await pageCdp
        .send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: Math.round(imgRect.x), y: Math.round(imgRect.y) })
        .catch(() => {});
      await sleep(400);
    }

    const clickedDownload = await pageCdp.evalJs(`(() => {
      const dlBtns = Array.from(document.querySelectorAll(${JSON.stringify(DOWNLOAD_BTN_SEL)}))
        .filter(el => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; });
      const btn = dlBtns[dlBtns.length - 1];
      if (btn) { btn.click(); return true; }
      return false;
    })()`);

    if (clickedDownload) {
      const dlDeadline = Date.now() + 8_000;
      while (Date.now() < dlDeadline) {
        const dlFile = findDownloadedFile(runDlDir);
        if (dlFile) {
          const ext = extname(dlFile).toLowerCase() || '.png';
          const destPath = resolve(outputDir, `${safeBase}-${randomUUID().slice(0, 8)}${ext}`);
          copyFileSync(dlFile, destPath);
          return { ok: true, filePath: destPath };
        }
        await sleep(300);
      }
    }

    const extFromMime = (mime) => {
      const m = String(mime).toLowerCase();
      if (m.includes('jpeg') || m.includes('jpg')) return '.jpg';
      if (m.includes('webp')) return '.webp';
      return '.png';
    };
    const saveBuffer = (buf, mime) => {
      const destPath = resolve(outputDir, `${safeBase}-${randomUUID().slice(0, 8)}${extFromMime(mime)}`);
      writeFileSync(destPath, buf);
      return { ok: true, filePath: destPath };
    };

    const tracked = imageRequests.get(targetSrc);
    if (tracked) {
      try {
        const bodyRes = await pageCdp.send('Network.getResponseBody', { requestId: tracked.requestId }, 15_000);
        if (bodyRes.body) {
          const buf = bodyRes.base64Encoded
            ? Buffer.from(bodyRes.body, 'base64')
            : Buffer.from(bodyRes.body, 'binary');
          if (buf.byteLength > 1024) return saveBuffer(buf, tracked.mimeType);
        }
      } catch {
        // fallback
      }
    }

    if (targetSrc.startsWith('data:image/') || targetSrc.startsWith('blob:')) {
      const dataUrl = await pageCdp.evalJs(`(async () => {
        const src = ${JSON.stringify(targetSrc)};
        if (src.startsWith('data:image/')) return src;
        const resp = await fetch(src);
        if (!resp.ok) throw new Error('fetch blob failed: ' + resp.status);
        const blob = await resp.blob();
        return await new Promise((res, rej) => {
          const r = new FileReader();
          r.onload = () => res(String(r.result || ''));
          r.onerror = () => rej(new Error('FileReader failed'));
          r.readAsDataURL(blob);
        });
      })()`);
      const match = dataUrl.match(/^data:image\/([a-zA-Z0-9+.-]+);base64,(.+)$/);
      if (match?.[1] && match?.[2]) {
        return saveBuffer(Buffer.from(match[2], 'base64'), `image/${match[1]}`);
      }
    }

    if (targetSrc.startsWith('http')) {
      const cookieRes = await pageCdp.send('Network.getCookies', { urls: [targetSrc] }).catch(() => ({ cookies: [] }));
      const cookieHeader = (cookieRes.cookies ?? []).map((c) => `${c.name}=${c.value}`).join('; ');
      const ua = await pageCdp.evalJs('navigator.userAgent').catch(() => 'Mozilla/5.0');
      const resp = await fetch(targetSrc, {
        headers: {
          ...(cookieHeader ? { Cookie: cookieHeader } : {}),
          Referer: 'https://gemini.google.com/',
          'User-Agent': ua,
        },
      });
      if (!resp.ok) throw new Error(`下载 Gemini 图片失败（HTTP ${resp.status}）`);
      const buf = Buffer.from(await resp.arrayBuffer());
      if (buf.byteLength <= 1024) throw new Error('下载到的 Gemini 图片内容异常（文件过小）');
      return saveBuffer(buf, resp.headers.get('content-type') ?? 'image/png');
    }

    throw new Error(`不支持的图片地址格式：${targetSrc.slice(0, 80)}`);
  } finally {
    pageCdp?.close();
    browserCdp?.close();
    await launched.close();
    try {
      rmSync(runDlDir, { recursive: true, force: true });
    } catch {
      // ignore
    }
  }
}

function parseArgs(argv) {
  const cmd = argv[2];
  const opts = { refs: [] };
  for (let i = 3; i < argv.length; i += 1) {
    const k = argv[i];
    if (k === '--refresh') opts.refresh = true;
    else if (k === '--profile-dir') opts.profileDir = argv[++i];
    else if (k === '--download-dir') opts.downloadDir = argv[++i];
    else if (k === '--output-dir') opts.outputDir = argv[++i];
    else if (k === '--prompt') opts.prompt = argv[++i];
    else if (k === '--ratio') opts.ratio = argv[++i];
    else if (k === '--name') opts.name = argv[++i];
    else if (k === '--ref') opts.refs.push(argv[++i]);
  }
  return { cmd, opts };
}

(async () => {
  const { cmd, opts } = parseArgs(process.argv);
  if (!opts.profileDir) throw new Error('missing --profile-dir');
  let out;
  if (cmd === 'status') out = await cmdStatus(opts);
  else if (cmd === 'login') out = await cmdLogin(opts);
  else if (cmd === 'generate') {
    if (!opts.downloadDir || !opts.outputDir || !opts.prompt) {
      throw new Error('missing required generate args');
    }
    out = await cmdGenerate(opts);
  } else {
    throw new Error(`unknown command: ${cmd}`);
  }
  process.stdout.write(`${JSON.stringify(out)}\n`);
})().catch((err) => {
  process.stdout.write(`${JSON.stringify({ ok: false, error: err instanceof Error ? err.message : String(err) })}\n`);
  process.exitCode = 1;
});
