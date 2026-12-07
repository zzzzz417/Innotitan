// 测试用的假内核：按行读 JSON-RPC。
//   initialize → 返回 protocolVersion；FAKE_PROTOCOL=2 时报 -32005；FAKE_INIT_FAIL=1 时第一次报错
//   echo → 原样返回参数
//   ask → 向客户端发请求 srv-1，收到响应后把结果作为 echo 的结果返回
//   crash → 立刻退出（退出码 3）
//   notify → 推一条通知
import { createInterface } from 'node:readline';

let initFailures = process.env.FAKE_INIT_FAIL ? 1 : 0;
const waiting = new Map();
const send = (message) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n');

createInterface({ input: process.stdin }).on('line', (line) => {
  const message = JSON.parse(line);
  if (message.method === undefined) {
    const id = waiting.get(message.id);
    waiting.delete(message.id);
    send({ id, result: message.result ?? { error: message.error } });
    return;
  }
  switch (message.method) {
    case 'initialize': {
      if (process.env.FAKE_PROTOCOL) {
        send({ id: message.id, error: { code: -32005, message: '协议版本不一致' } });
      } else if (initFailures > 0) {
        initFailures -= 1;
        send({ id: message.id, error: { code: -32000, message: '后端连不上' } });
      } else {
        send({ id: message.id, result: { serverInfo: { name: 'fake', version: '0' }, protocolVersion: message.params.protocolVersion, pid: process.pid } });
      }
      break;
    }
    case 'echo':
      send({ id: message.id, result: message.params });
      break;
    case 'ask':
      waiting.set('srv-1', message.id);
      send({ id: 'srv-1', method: 'item/tool/requestUserInput', params: { threadId: 't1' } });
      break;
    case 'notify':
      send({ method: 'turn/started', params: { threadId: 't1', turnId: 'u1' } });
      send({ id: message.id, result: null });
      break;
    case 'crash':
      process.exit(3);
  }
});
