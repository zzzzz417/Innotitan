/** A one-shot Worker with deterministic cancellation and no callbacks after settlement. */
export function startProductionJob<T>(
  worker: Worker,
  input: unknown,
  onResult: (result: T) => void,
  onError: (message: string) => void,
  timeoutMs = 60000,
  transfer: Transferable[] = []
): () => void {
  let stopped = false;
  const stop = () => {
    if (stopped) return;
    stopped = true;
    clearTimeout(timer);
    worker.terminate();
  };
  const fail = (message: string) => {
    if (stopped) return;
    stop();
    onError(message);
  };
  worker.onmessage = (event: MessageEvent<{ result?: T; error?: string }>) => {
    if (stopped) return;
    if (event.data.error) {
      fail(event.data.error);
      return;
    }
    if (event.data.result === undefined) {
      fail('Empty worker response / 计算未返回结果');
      return;
    }
    stop();
    onResult(event.data.result);
  };
  worker.onerror = (event) => fail(event.message || 'Worker failed / 后台计算失败');
  worker.onmessageerror = () => fail('Invalid worker response / 后台计算结果无法读取');
  const timer = setTimeout(
    () =>
      fail('Processing exceeded 60 seconds; simplify the model / 处理超过 60 秒，请简化模型后重试'),
    timeoutMs
  );
  try {
    worker.postMessage(input, transfer);
  } catch (error) {
    fail(String(error));
  }
  return stop;
}
