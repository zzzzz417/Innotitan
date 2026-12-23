// 在 Web 端界面里进工作区、发一句话、等这一轮结束，返回页面文字。由 tests/e2e.mjs 交给开发自测钩子执行。
// 第二次启动（`window.__E2E_REOPEN__` 由 e2e.mjs 在脚本前面加上）先等上次的对话恢复出来，再接着问一句。
(async () => {
  const reopen = Boolean(window.__E2E_REOPEN__);
  const prompt = reopen ? '再高一点' : '做一个 20 毫米的立方体';
  const reply = reopen ? '好的。' : '做好了';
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

  // 还没填密钥时的提示（第一次启动）；填好后自动进入。
  let boot = '';
  if (!reopen) {
    await until(() => document.body.innerText.includes('auth.json'), 4000);
    boot = document.body.innerText.replace(/\s+/g, ' ');
  }

  // 第一次在首页，点进工作区；重开时直接回到上次的工作区。
  if (!(await until(() => button('进入工作区') || button('发送'), 20000))) {
    return `没有工作区：${document.body.innerText.slice(0, 300)}`;
  }
  if (button('进入工作区')) {
    button('暂不需要')?.click();
    await wait(300);
    button('进入工作区').click();
  }

  // 工作区的输入框：和“发送”按钮在同一块里的那个。
  const composer = await until(() => {
    let node = button('发送');
    while (node && !node.querySelector('textarea')) node = node.parentElement;
    const textarea = node?.querySelector('textarea');
    return textarea && !textarea.disabled ? textarea : null;
  }, 20000);
  if (!composer) return `没有输入框：${document.body.innerText.slice(0, 300)}`;
  if (reopen && !(await until(() => document.body.innerText.includes('做好了'), 15000))) {
    return `上次的对话没有恢复：\n${document.body.innerText.slice(0, 1500)}`;
  }
  // 恢复出来的对话里截图还在：展开工作过程和工具，数一数截图。
  let restoredImages = 0;
  if (reopen) {
    for (let round = 0; round < 4; round += 1) {
      for (const toggle of document.querySelectorAll('button[aria-expanded="false"]')) {
        if (toggle.closest('[class*="ai-work"]') || (toggle.getAttribute('aria-label') || '').includes('展开工作过程')) {
          toggle.click();
        }
      }
      await wait(300);
    }
    restoredImages = document.querySelectorAll('img[src^="data:image/"]').length;
  }
  // 第一次换个模型：Radix 的下拉框用键盘操作最稳。
  let chosen = '';
  if (!reopen) {
    const trigger = await until(() => document.querySelector('[aria-label="选择模型"]'), 10000);
    if (!trigger) return '没有模型选择框';
    const press = (node, key) => node.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
    const before = trigger.innerText.trim();
    trigger.focus();
    press(trigger, 'Enter');
    const option = await until(
      () => [...document.querySelectorAll('[role="option"]')].find((o) => o.innerText.includes('模型乙')),
      5000
    );
    if (!option) return '模型列表没有打开';
    option.focus();
    press(option, 'Enter');
    await until(() => document.querySelector('[aria-label="选择模型"]')?.innerText.includes('模型乙'), 5000);
    chosen = `${before} → ${document.querySelector('[aria-label="选择模型"]')?.innerText.trim()}`;
  }
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(composer, prompt);
  composer.dispatchEvent(new Event('input', { bubbles: true }));
  await wait(300);
  const send = await until(() => {
    const b = button('发送');
    return b && !b.disabled ? b : null;
  }, 10000);
  if (!send) return `发送按钮不可用：${document.body.innerText.slice(0, 1500)}`;
  send.click();

  const replies = () => document.body.innerText.split(reply).length - 1;
  if (!(await until(() => replies() >= 1, 90000))) {
    return `这一轮没有结束：\n${document.body.innerText.slice(0, 2000)}`;
  }
  // 等对话和项目文件写盘（防抖 1 秒）。
  await wait(3000);
  return reopen ? `${document.body.innerText}\nE2E-IMAGES: ${restoredImages}` : `${document.body.innerText}\nE2E-MODEL: ${chosen}\nE2E-BOOT: ${boot}`;
})();
