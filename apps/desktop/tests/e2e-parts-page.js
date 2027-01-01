// tests/e2e-parts.mjs 的页面脚本：在工作区里依次发几句话，记下每一步界面的反应。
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
  // 记下还在用的 OFF：截图用的画完就释放，剩下的是预览窗口里的模型。
  const models = new Map();
  const { createObjectURL, revokeObjectURL } = URL;
  URL.createObjectURL = (blob) => {
    const url = createObjectURL.call(URL, blob);
    if (blob.type.startsWith('text/plain')) models.set(url, blob);
    return url;
  };
  URL.revokeObjectURL = (url) => {
    models.delete(url);
    revokeObjectURL.call(URL, url);
  };
  /** 预览里模型的外形尺寸。 */
  const previewSize = async () => {
    const blob = [...models.values()].at(-1);
    if (!blob) return '';
    const [head, ...lines] = (await blob.text()).replace(/^OFF\s*/, '').split('\n').filter((l) => l.trim());
    const points = lines.slice(0, Number(head.trim().split(/\s+/)[0])).map((l) => l.trim().split(/\s+/).map(Number));
    return [0, 1, 2].map((k) => (Math.max(...points.map((p) => p[k])) - Math.min(...points.map((p) => p[k]))).toFixed(1)).join(' x ');
  };
  const steps = [];
  const check = (name, ok, extra = '') => steps.push({ name, ok: Boolean(ok), ...(ok ? {} : { extra: extra || page().slice(-900) }) });
  const done = () => `${JSON.stringify({ steps })}\n${page()}`;

  if (!(await until(() => button('进入工作区') || button('发送'), 20000))) return done();
  if (button('进入工作区')) {
    button('暂不需要')?.click();
    await wait(300);
    button('进入工作区').click();
  }
  const idle = () => !button('停止') && !button('取消') && button('发送');
  const composer = () => {
    let node = button('发送');
    while (node && !node.querySelector('textarea')) node = node.parentElement;
    const area = node?.querySelector('textarea');
    return area && !area.disabled ? area : null;
  };
  const say = async (text, image) => {
    const area = await until(() => idle() && composer(), 15000);
    if (!area) return;
    if (image) {
      const data = new DataTransfer();
      data.items.add(image);
      area.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: data }));
      await wait(1500);
    }
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(area, text);
    area.dispatchEvent(new Event('input', { bubbles: true }));
    (await until(() => (button('发送') && !button('发送').disabled ? button('发送') : null), 8000))?.click();
  };
  const turn = async (name, text, reply, ms, image) => {
    await say(text, image);
    check(name, (await until(() => page().includes(reply), ms)) && (await until(idle, 8000)));
  };
  /** 展开所有工作过程和工具。 */
  const expand = async () => {
    for (let round = 0; round < 4; round += 1) {
      for (const toggle of document.querySelectorAll('button[aria-expanded="false"]')) {
        if (toggle.closest('[class*="ai-work"]') || (toggle.getAttribute('aria-label') || '').includes('展开工作过程')) toggle.click();
      }
      await wait(300);
    }
  };
  const images = () => document.querySelectorAll('img[src^="data:image/"]').length;

  await turn('逐件做、逐个装入', '场景分件', '分件完成', 90000);
  await wait(1500);
  const size = await previewSize();
  check('预览里是装好的总装', /^80\.0 x 40\.0 x (4[3-9]|5\d)/.test(size), `预览的尺寸：${size}`);
  // 尺寸在 params.scad 里：看装配、看零件时参数面板都有，改了写回那个文件。
  const sized = async (pattern) => {
    let now = '';
    for (let t = 0; t < 15000; t += 300) {
      now = await previewSize();
      if (pattern.test(now)) return { ok: true };
      await wait(300);
    }
    return { ok: false, now };
  };
  const control = (name) => document.querySelector(`[data-testid="customizer-control-${name}"]`);
  /** 在文件列表里点一个文件。窗口窄时列表默认收着，先打开；点不到要说出来，不然只会看到预览没变。 */
  const view = async (path) => {
    const row = () => document.querySelector(`[data-testid="project-file"][data-path="${path}"][aria-disabled="false"]`);
    if (!document.querySelector('[data-testid="project-files"]')) document.querySelector('[data-testid="toggle-project-files"]')?.click();
    const found = await until(row, 5000);
    check(`文件列表里有 ${path}`, found);
    found?.click();
  };
  document.querySelector('[data-testid="preview-toggle-parameters"]')?.click();
  check('看装配时有共用参数和输出模式', (await until(() => control('deep') && control('model_mode'), 5000)));
  const set = async (name, value) => {
    const field = control(name)?.querySelector('input');
    if (!field) return;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(field, value);
    field.dispatchEvent(new Event('input', { bubbles: true }));
    await wait(100);
    field.dispatchEvent(new FocusEvent('focusout', { bubbles: true })); // 测试窗口没有焦点，blur() 不发事件。
  };
  await set('deep', '4');
  const taller = await sized(/^80\.0 x 40\.0 x 49\.0$/);
  check('改了参数，装配跟着变', taller.ok, `预览的尺寸：${taller.now}`);
  check('只有它算改过', control('deep')?.innerText.includes('Edited') && !control('model_mode')?.innerText.includes('Edited'), control('deep')?.innerText);
  await view('parts/gpu/card.scad');
  const card = await sized(/^70\.0 x 2\.0 x 40\.0$/);
  check('零件文件单独看得到', card.ok, `预览的尺寸：${card.now}`);
  check('看零件时也有共用参数', control('deep') && !control('model_mode'));
  await set('deep', '5');
  await wait(1000);
  await view('main.scad');
  const back = await sized(/^80\.0 x 40\.0 x 48\.0$/);
  check('看零件时改的参数，回到装配也是新的', back.ok, `预览的尺寸：${back.now}`);
  document.querySelector('[data-testid="preview-toggle-parameters"]')?.click();
  await wait(500);

  await expand();
  // 1 次总体方案、5 次做零件、2 次装入，每次都有图。
  check('界面上有方案、零件和装配的图', images() >= 8, `只有 ${images()} 张\n${page().slice(-1500)}`);
  check('工具有中文名', !/outline assembly|plan parts|build part|install group/i.test(page()), page().slice(-1500));
  const before = images();

  await turn('真的算一次仿真', '场景计算', '计算完成', 40000);
  await expand();
  check('界面上有应力图', images() > before, `${before} → ${images()}`);
  check('仿真有中文名', !/simulate/i.test(page()), page().slice(-900));

  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 200;
  canvas.getContext('2d').fillRect(40, 40, 120, 120);
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
  await turn('带参考图提问', '场景看图', '看图完成', 20000, new File([blob], 'ref.png', { type: 'image/png' }));
  await wait(3000);
  return done();
})();
