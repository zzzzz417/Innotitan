// 起真的 Electron，从调试端口操作主进程和页面。

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const app = fileURLToPath(new URL('..', import.meta.url));

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** 连上一个调试端口，返回“执行表达式”的函数。 */
async function attach(url) {
  const socket = new WebSocket(url);
  await new Promise((resolve, reject) => ((socket.onopen = resolve), (socket.onerror = reject)));
  let next = 0;
  const waiting = new Map();
  socket.onmessage = ({ data }) => {
    const reply = JSON.parse(data);
    waiting.get(reply.id)?.(reply);
  };
  const send = (method, params) =>
    new Promise((resolve) => {
      waiting.set((next += 1), resolve);
      socket.send(JSON.stringify({ id: next, method, params }));
    });
  return {
    close: () => socket.close(),
    send,
    async run(body) {
      const { result } = await send('Runtime.evaluate', {
        expression: `(async () => { ${body} })()`,
        awaitPromise: true,
        returnByValue: true,
      });
      if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
      return result.result.value;
    },
  };
}

/** 启动应用，等工作区出来。返回在主进程、页面里执行代码和点菜单的函数。 */
export async function launchApp({ home, userData, platform }) {
  const child = spawn(createRequire(import.meta.url)('electron'), ['--inspect=0', '.', '--remote-debugging-port=0'], {
    cwd: app,
    env: {
      ...process.env,
      INNOTITAN_HOME: home,
      INNOTITAN_DESKTOP_USER_DATA: userData,
      ...(platform ? { INNOTITAN_DESKTOP_PLATFORM: platform } : {}),
    },
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  process.on('exit', () => child.kill('SIGKILL'));
  let log = '';
  child.stderr.on('data', (chunk) => (log += chunk));
  const exited = new Promise((resolve) => child.on('exit', resolve));
  const until = async (what, check, seconds = 40) => {
    for (const end = Date.now() + seconds * 1000; Date.now() < end; await sleep(100)) {
      const value = await check().catch(() => null);
      if (value) return value;
    }
    throw new Error(`等不到：${what}\n${log.slice(-2000)}`);
  };
  const main = await attach(await until('主进程调试端口', async () => log.match(/Debugger listening on (ws:\S+)/)?.[1]));
  const devtools = await until('页面调试端口', async () => log.match(/DevTools listening on ws:\/\/([^/]+)/)?.[1]);
  const target = await until('页面', async () => {
    const list = await (await fetch(`http://${devtools}/json`)).json();
    return list.find((item) => item.type === 'page' && item.url.startsWith('app://'));
  });
  const page = await attach(target.webSocketDebuggerUrl);
  const electron = `const { app, BrowserWindow, Menu, screen } = process.getBuiltinModule('module').createRequire(process.cwd() + '/')('electron'); const win = BrowserWindow.getAllWindows()[0];`;
  const inMain = (body) => main.run(`${electron} ${body}`);
  await until('工作区', () => page.run(`return !!document.querySelector('[data-testid="workspace-toggle-chat"]')`));
  await sleep(800);
  // 第一次打开的新手引导。
  await page.run(`[...document.querySelectorAll('button')].find((x) => x.innerText.trim() === '暂不需要')?.click()`);
  await sleep(500);
  return {
    inMain,
    page,
    until,
    exited,
    menu: (id) => inMain(`Menu.getApplicationMenu().getMenuItemById(${JSON.stringify(id)}).click()`),
    expect: (what, body) => until(what, () => page.run(body), 10),
    async quit() {
      await inMain('setTimeout(() => app.quit(), 0)');
      main.close(); // 接着调试器时 Node 不肯退出。
      const code = await Promise.race([exited, sleep(15000).then(() => 'timeout')]);
      assert.equal(code, 0, `退出不了：${code}`);
    },
  };
}
