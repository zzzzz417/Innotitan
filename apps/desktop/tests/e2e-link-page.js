// tests/e2e-link.mjs 的页面脚本：在工作区里依次发几句话，记下每一步界面的反应。
(async () => {
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const until = async (test, ms) => {
    for (let t = 0; t < ms; t += 100) {
      const value = test();
      if (value) return value;
      await wait(100);
    }
    return null;
  };
  const button = (label) =>
    [...document.querySelectorAll('button')].find(
      (b) => (b.innerText || '').trim() === label || b.getAttribute('aria-label') === label
    );
  const page = () => document.body.innerText;
  const steps = [];
  const check = (name, ok, extra = '') => steps.push({ name, ok: Boolean(ok), ...(ok ? {} : { extra: extra || page().slice(-700) }) });
  const done = () => JSON.stringify({ steps });

  if (!(await until(() => button('进入工作区') || button('发送'), 20000))) return done();
  if (button('进入工作区')) {
    button('暂不需要')?.click();
    await wait(300);
    button('进入工作区').click();
  }
  const composer = () => {
    for (const label of ['发送', '停止', '取消']) {
      let node = button(label);
      while (node && !node.querySelector('textarea')) node = node.parentElement;
      const area = node?.querySelector('textarea');
      if (area && !area.disabled) return area;
    }
    return null;
  };
  /** 空闲：没有停止按钮。 */
  const idle = () => !button('停止') && !button('取消') && button('发送');
  const say = async (text) => {
    const area = await until(() => idle() && composer(), 15000);
    if (!area) return false;
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(area, text);
    area.dispatchEvent(new Event('input', { bubbles: true }));
    const send = await until(() => (button('发送') && !button('发送').disabled ? button('发送') : null), 8000);
    send?.click();
    return Boolean(send);
  };
  const card = () => document.querySelector('[data-testid="ai-ask-user-card"]');
  const turn = async (name, text, reply) => {
    await say(text);
    check(name, (await until(() => page().includes(reply), 30000)) && (await until(idle, 8000)));
  };

  await say('场景提问');
  if (await until(card, 15000)) {
    [...card().querySelectorAll('[role="radio"]')].find((o) => o.innerText.includes('PETG')).click();
    await wait(200);
    card().querySelector('[data-testid="ai-ask-user-continue"]').click();
  }
  check('提问并作答', (await until(() => page().includes('提问完成'), 15000)) && (await until(idle, 8000)));

  const history = () => [...document.querySelectorAll('button')].find((b) => (b.innerText || '').trim() === '对话记录');
  history()?.click();
  const listed = () => document.querySelector('[data-testid="conversation-item"]')?.innerText.includes('假标题');
  check('侧栏用模型起的标题', await until(listed, 8000));
  history()?.click();
  await wait(300);

  await say('场景仿真');
  if (await until(card, 15000)) {
    check('大仿真先说明时间和占用', /9 个工况.*分钟.*CPU.*GB/s.test(card().innerText), card().innerText);
    [...card().querySelectorAll('[role="radio"]')].find((o) => o.innerText.includes('先不算')).click();
    await wait(200);
    card().querySelector('[data-testid="ai-ask-user-continue"]').click();
  }
  check('大仿真先问用户', (await until(() => page().includes('仿真先不算'), 15000)) && (await until(idle, 8000)));

  await turn('编译失败后改好', '场景编译', '编译完成');

  await turn('让模型改项目名', '场景改名', '改名完成');
  const renamed = () => document.querySelector('[data-testid="project-rail-item"]')?.title === '我的盒子';
  check('项目列表换成新名字', await until(renamed, 5000));

  await say('场景停止');
  await until(() => page().includes('说到一半'), 10000);
  (button('停止') || button('取消'))?.click();
  check('停止', await until(idle, 8000));
  await turn('停止后马上再发', '场景停后', '停后完成');

  await say('场景报错');
  check('模型报错显示出来', (await until(() => page().includes('假服务拒绝'), 15000)) && (await until(idle, 8000)));

  await say('场景过载');
  const overloaded = await until(() => /假服务过载|一轮已经结束/.test(page()) && idle(), 30000);
  check('重试后还是失败，说出真正的原因', overloaded && page().includes('假服务过载') && !page().includes('一轮已经结束'));

  await say('场景崩溃');
  await until(() => page().includes('崩溃') && button('停止'), 5000);
  await wait(1500);
  check('内核崩溃后这一轮结束，说明原因', (await until(idle, 8000)) && page().includes('内核意外退出'));
  if (!idle()) (button('停止') || button('取消'))?.click();
  await wait(1500);
  await turn('崩溃后接着聊', '场景崩后', '崩后完成');

  await say('场景问崩');
  check('第二次提问', await until(card, 10000));
  await wait(3000);
  check('提问时内核崩溃，这一轮结束', (await until(idle, 8000)) && !card() && page().includes('内核意外退出'));
  if (!idle()) (button('停止') || button('取消'))?.click();
  await wait(1500);
  await turn('提问崩溃后接着聊', '场景收尾', '收尾完成');
  return done();
})();
