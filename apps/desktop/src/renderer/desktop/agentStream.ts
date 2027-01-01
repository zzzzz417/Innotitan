// 对话交给内核跑：Web 端的 useAiAgent 原本在浏览器里用 AI SDK 的 `streamText` 调模型、执行工具；
// 桌面端替换它的 `startAiStream`，把内核一轮的通知（item/*、turn/*）翻译成 AI SDK 的流事件。
// useAiAgent 只读 `fullStream`（Web 端的端到端测试也是这样替换的），消息模型、工具卡片、
// 提问卡片、草稿和附件都照用 Web 端的。
//
// 一段对话对应一个内核会话（记在对话记录里），第一次发消息时开。模型、工具、重试都在内核里；
// 界面这边的工具不会执行；useAiAgent 的超时和重试在构建时关掉（见 vite.config.ts 的 `uiPatches`）。

import type { TextStreamPart, ToolSet } from 'ai';
import type { Item, ServerNotification, Usage, UserImage } from '@bindings/index';
import { createModel } from '@ui/services/aiService';
import { ASK_USER_TOOL_NAME, buildAskUserTools, type AskUserResult } from '@ui/utils/aiAskUser';
import type { AttachmentStore, Message } from '@ui/types/aiChat';
import type { IncomingRequest } from '../../shared/bridge';
import { getConversationThreadId, setConversationThread } from '../aiConversationService.desktop';
import { call, ErrorCode, KernelError, onAnyNotification, onServerRequest, desktopBridge } from './kernel';
import { setProjectDisplayName } from '@ui/stores/projectMetadataStore';
import { getProjectState } from '@ui/stores/projectStore';
import { splitPath } from '../../shared/projectKey';
import { clearChanged } from './filesPanel';
import { flushWorkspace, locateProject, setMainFile } from './workspace';

type Part = TextStreamPart<ToolSet>;
type StreamArgs = { model: unknown; abortSignal?: AbortSignal };
type ModelFactory = typeof createModel;

const MAX_IMAGES = 4;
/** 改文件的工具：成功时内核回 `✅ …` 文本，编辑通过编译、渲染完时后面附着几何报告。 */
const MUTATING_TOOLS = new Set(['apply_edit', 'replace_file', 'create_file']);
const GEOMETRY_MARKER = '\n\nRendered geometry after this edit:\n';

interface TurnInfo {
  sessionId: string;
  projectPath: string | null;
  /** 项目 ID（入口文件的 file.id）；路径可能变，ID 不变。 */
  projectId: string | null;
  streamed: boolean;
  /** 这一轮没成的原因。 */
  failure?: string;
}

/** useAiAgent 的 turnId → 这一轮属于哪段对话。 */
const turns = new Map<string, TurnInfo>();
/** createModel 返回的模型 → 模型 ID 和 turnId（startAiStream 只拿得到模型）。 */
const models = new WeakMap<object, { modelId: string | null; turnId: string | null }>();
/** 每段对话最近一条用户消息（useAiAgent 把消息转给模型前记下）。 */
const inputs = new Map<string, { text: string; images: UserImage[] }>();
/** 这次运行里内核已经加载的会话。 */
const loadedThreads = new Set<string>();

export function registerKernelTurn(turnId: string, sessionId: string, projectPath: string | null): void {
  const projectId = projectPath ? (getProjectState().files[projectPath]?.id ?? null) : null;
  turns.set(turnId, { sessionId, projectPath, projectId, streamed: false });
  const key = projectPath && splitPath(projectPath)?.key;
  if (key) clearChanged((path) => path.startsWith(`${key}/`));
  // 只留最近的几轮。
  if (turns.size > 32) turns.delete(turns.keys().next().value!);
}

/** 记下这段对话最后一条用户消息：文本和参考图交给内核。 */
export function recordKernelInput(sessionId: string, messages: Message[], attachments: AttachmentStore): void {
  const last = [...messages].reverse().find((message) => message.type === 'user');
  if (!last || last.type !== 'user') return;
  const text = last.parts
    .flatMap((part) => (part.type === 'text' && part.text.trim() ? [part.text] : []))
    .join('\n\n');
  const images: UserImage[] = [];
  for (const part of last.parts) {
    if (part.type !== 'image' || images.length >= MAX_IMAGES) continue;
    const attachment = attachments[part.attachmentId];
    if (!attachment?.normalizedData) continue;
    images.push({
      filename: part.filename,
      mediaType: attachment.normalizedMimeType ?? part.mimeType,
      data: attachment.normalizedData.replace(/^data:[^,]*;base64,/, ''),
      ...(part.width ? { width: part.width } : {}),
      ...(part.height ? { height: part.height } : {}),
    });
  }
  inputs.set(sessionId, { text, images });
}

/** 包一层 createModel：记下模型 ID（界面里是 `tier-<模型 ID>`）和这一轮的 ID。 */
export const createKernelModel: ModelFactory = (config, usageContext, dynamicContext) => {
  const model = createModel(config, usageContext, dynamicContext);
  const modelId = config.model.startsWith('tier-') ? config.model.slice(5) : null;
  models.set(model as object, { modelId, turnId: usageContext?.turnId ?? null });
  return model;
};

/** 推送式的异步队列：内核通知进来，useAiAgent 按顺序读。 */
function channel<T>() {
  const buffer: T[] = [];
  let waiting: ((result: IteratorResult<T>) => void) | null = null;
  let closed = false;
  return {
    push(value: T) {
      if (closed) return;
      if (waiting) {
        const resolve = waiting;
        waiting = null;
        resolve({ value, done: false });
      } else buffer.push(value);
    },
    close() {
      closed = true;
      if (waiting) {
        const resolve = waiting;
        waiting = null;
        resolve({ value: undefined, done: true });
      }
    },
    next(): Promise<IteratorResult<T>> {
      if (buffer.length) return Promise.resolve({ value: buffer.shift()!, done: false });
      if (closed) return Promise.resolve({ value: undefined, done: true });
      return new Promise((resolve) => (waiting = resolve));
    },
  };
}

async function ensureThread(info: TurnInfo): Promise<string> {
  const { root, inner } = locateProject(info.projectPath);
  let threadId = getConversationThreadId(info.sessionId);
  if (threadId) {
    try {
      if (!loadedThreads.has(threadId)) {
        await call('thread/resume', { threadId, projectRoot: root });
        loadedThreads.add(threadId);
      }
    } catch (error) {
      // 内核里的会话没了（被删、换了数据目录）：开一个新的接着聊。
      if (!(error instanceof KernelError && error.code === ErrorCode.threadNotFound)) throw error;
      loadedThreads.delete(threadId);
      threadId = null;
    }
  }
  if (!threadId) {
    const started = await call('thread/start', {
      projectRoot: root,
      renderTarget: inner,
    });
    threadId = started.thread.threadId;
    loadedThreads.add(threadId);
    await setConversationThread(info.sessionId, threadId, null);
  }
  return threadId;
}

/** 这一轮的主文件，和用户正在看的文件（同一个项目里、不是主文件时）。 */
function turnFiles(projectPath: string | null): { renderTarget: string; viewingFile?: string } {
  const { root, inner } = locateProject(projectPath);
  const viewed = getProjectState().renderTargetPath;
  if (!viewed) return { renderTarget: inner };
  const viewing = locateProject(viewed);
  return { renderTarget: inner, ...(viewing.root === root && viewing.inner !== inner ? { viewingFile: viewing.inner } : {}) };
}

async function startTurn(
  threadId: string,
  projectRoot: string,
  input: { text: string; images: UserImage[] },
  files: ReturnType<typeof turnFiles>,
  modelId: string | null
): Promise<string> {
  const { text, images } = input;
  const params = { threadId, text, ...files, ...(modelId ? { model: modelId } : {}), ...(images.length ? { images } : {}) };
  try {
    return (await call('turn/start', params)).turnId;
  } catch (error) {
    // 内核重启过，会话还没加载。
    if (!(error instanceof KernelError && error.code === ErrorCode.threadNotFound)) throw error;
    loadedThreads.delete(threadId);
    await call('thread/resume', { threadId, projectRoot });
    return (await call('turn/start', params)).turnId;
  }
}

function describeStartError(error: unknown): string {
  if (error instanceof KernelError) {
    if (error.code === ErrorCode.projectBusy) return '这个项目的另一段对话正在跑，等它这一轮结束再发。';
    if (error.code === ErrorCode.turnInProgress) return '这段对话上一轮还没结束。';
    if (error.code === ErrorCode.kernelGone) return '内核没有运行，稍后再试。';
    return error.message;
  }
  return error instanceof Error ? error.message : String(error);
}

/** 用户在对话里让模型改项目名：内核已经写进 project.json，界面跟着换，算用户自己起的。 */
function renamedByAgent(projectId: string | null, output: string | undefined): void {
  const name = /^✅ Project renamed to (.+)\.$/.exec(output?.trim() ?? '')?.[1];
  if (projectId && name) setProjectDisplayName(projectId, name, { source: 'user' });
}

/** 模型换了主文件：内核已经写进 project.json，界面跟着换。 */
function mainFileSetByAgent(projectPath: string | null, item: Extract<Item, { type: 'toolCall' }>): void {
  const key = projectPath && splitPath(projectPath)?.key;
  const path = toolInput(item).file_path;
  if (!key || typeof path !== 'string') return;
  const inner = path.split(/[\\/]/).filter((part) => part && part !== '.').join('/');
  void setMainFile(`${key}/${inner}`).catch((error: unknown) => console.warn('[agent] 主文件没有跟着换：', error));
}

function parseJson(text: string | undefined): unknown {
  if (text === undefined) return undefined;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return text;
  }
}

function toolInput(item: Extract<Item, { type: 'toolCall' }>): Record<string, unknown> {
  const parsed = parseJson(item.arguments);
  return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
    ? (parsed as Record<string, unknown>)
    : { arguments: item.arguments };
}

/**
 * 换成 Web 端编辑工具的结果格式（`{status, message, verification}`），界面据此判断这一轮
 * 改完的模型是否已经编译、有几何证据（apps/ui aiTurnCompletion）。
 */
function mutationOutput(text: string): unknown {
  if (!text.startsWith('✅')) return text;
  const at = text.indexOf(GEOMETRY_MARKER);
  const geometry = at >= 0 ? text.slice(at + GEOMETRY_MARKER.length) : undefined;
  return { status: 'success', message: text, verification: { compiled: true, ...(geometry ? { geometry } : {}) } };
}

function toolOutput(item: Extract<Item, { type: 'toolCall' }>): unknown {
  if (MUTATING_TOOLS.has(item.name) && item.output !== undefined) return mutationOutput(item.output);
  const parsed = parseJson(item.output);
  const image = item.images?.[0];
  if (!image) return parsed ?? '';
  const imageDataUrl = `data:${image.mediaType};base64,${image.data}`;
  return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
    ? { ...(parsed as Record<string, unknown>), image_data_url: imageDataUrl }
    : { output: parsed ?? '', image_data_url: imageDataUrl };
}

function toUsage(usage: Usage | null) {
  const input = usage?.inputTokens ?? 0;
  const cached = usage?.cachedInputTokens ?? 0;
  const output = usage?.outputTokens ?? 0;
  const reasoning = usage?.reasoningTokens ?? 0;
  return {
    inputTokens: input,
    inputTokenDetails: { noCacheTokens: input - cached, cacheReadTokens: cached, cacheWriteTokens: undefined },
    outputTokens: output,
    outputTokenDetails: { textTokens: output - reasoning, reasoningTokens: reasoning },
    totalTokens: input + output,
    reasoningTokens: reasoning,
    cachedInputTokens: cached,
  };
}

function clip(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

/** 内核的 `ask_user` 请求：用 Web 端的提问卡片问用户，答案按选项序号交回内核。 */
async function askUser(
  request: Extract<IncomingRequest, { method: 'item/tool/requestUserInput' }>,
  toolCallId: string,
  signal: AbortSignal
): Promise<void> {
  const bridge = desktopBridge();
  const questions = request.params.questions.slice(0, 4).map((question) => ({
    header: clip(question.header, 24),
    question: clip(question.question, 240),
    options: question.options.slice(0, 3).map((option) => ({
      label: clip(option.label, 80),
      ...(option.description ? { description: clip(option.description, 200) } : {}),
      recommended: option.recommended,
    })),
    allowCustom: question.allowCustom,
  }));
  const skipped = { answers: request.params.questions.map(() => ({ kind: 'skipped' as const })) };
  try {
    const execute = buildAskUserTools()[ASK_USER_TOOL_NAME]!.execute!;
    const result = (await execute({ questions }, { toolCallId, messages: [], abortSignal: signal })) as AskUserResult;
    if (result.status !== 'answered') return bridge.respond(request.id, skipped);
    const answers = questions.map((question, index) => {
      const answer = result.answers[index];
      if (!answer || answer.source === 'skipped') return { kind: 'skipped' as const };
      if (answer.source === 'custom') return { kind: 'custom' as const, text: answer.answer };
      const chosen = question.options.findIndex((option) => option.label === answer.answer);
      return chosen >= 0 ? { kind: 'option' as const, index: chosen } : { kind: 'skipped' as const };
    });
    bridge.respond(request.id, { answers });
  } catch (error) {
    console.warn('[agent] 提问卡片出错，按跳过处理：', error);
    bridge.respond(request.id, skipped);
  }
}

/** 替换 useAiAgent 的 startAiStream。 */
export async function startKernelStream(args: StreamArgs): Promise<{ fullStream: AsyncIterable<Part> }> {
  const out = channel<Part>();
  const fullStream: AsyncIterable<Part> = { [Symbol.asyncIterator]: () => ({ next: () => out.next() }) };
  const model = args.model && typeof args.model === 'object' ? models.get(args.model) : undefined;
  const info = model?.turnId ? turns.get(model.turnId) : undefined;
  const fail = (message: string) => {
    if (info) info.failure ??= message;
    out.push({ type: 'error', error: new Error(message) } as Part);
    out.close();
    return { fullStream };
  };
  if (!model || !info) return fail('桌面端找不到这一轮对应的对话');
  // 空回复追问等会再调一次：内核这一轮已经完了，不能重发，把原来的原因说出来。
  if (info.streamed) return fail(info.failure ?? '模型这一轮没有给出回答就结束了。可以再发一次，或者换个说法。');
  info.streamed = true;
  const input = inputs.get(info.sessionId);
  if (!input || (!input.text && input.images.length === 0)) return fail('没有要发送的内容');

  const signal = args.abortSignal ?? new AbortController().signal;
  let threadId: string;
  let projectRoot: string;
  let files: ReturnType<typeof turnFiles>;
  try {
    await flushWorkspace();
    projectRoot = locateProject(info.projectPath).root;
    files = turnFiles(info.projectPath);
    threadId = await ensureThread(info);
  } catch (error) {
    return fail(describeStartError(error));
  }

  // 先订阅再开始这一轮，开头的通知不会漏。
  let turnId: string | null = null;
  const early: ServerNotification[] = [];
  const opened = new Set<string>();
  const toolsCalled = new Set<string>();
  const partId = (itemId: string) => `${turnId}:${itemId}`;
  let stepOpen = false;
  let toolsSinceStep = false;
  let answered = false;
  let finished = false;

  const finishStep = (finishReason: string, usage: Usage | null) => {
    if (!stepOpen) return;
    stepOpen = false;
    out.push({
      type: 'finish-step',
      response: { id: turnId ?? '', timestamp: new Date(), modelId: model.modelId ?? 'kernel' },
      usage: toUsage(usage),
      finishReason,
      rawFinishReason: finishReason,
      providerMetadata: undefined,
    } as Part);
  };
  /** 工具跑完之后模型再开口算新的一步。 */
  const modelOutput = () => {
    if (stepOpen && toolsSinceStep) finishStep('tool-calls', null);
    if (!stepOpen) {
      out.push({ type: 'start-step', request: {}, warnings: [] } as unknown as Part);
      stepOpen = true;
      toolsSinceStep = false;
    }
  };
  const openPart = (id: string, kind: 'text' | 'reasoning') => {
    if (opened.has(id)) return;
    modelOutput();
    opened.add(id);
    out.push({ type: kind === 'text' ? 'text-start' : 'reasoning-start', id } as Part);
  };
  const closeParts = () => {
    for (const id of opened) out.push({ type: id.endsWith('#r') ? 'reasoning-end' : 'text-end', id } as Part);
    opened.clear();
  };
  const callTool = (item: Extract<Item, { type: 'toolCall' }>) => {
    const id = partId(item.id);
    if (toolsCalled.has(id)) return;
    modelOutput();
    toolsCalled.add(id);
    answered = false;
    out.push({ type: 'tool-input-start', id, toolName: item.name } as Part);
    out.push({ type: 'tool-input-end', id } as Part);
    out.push({ type: 'tool-call', toolCallId: id, toolName: item.name, input: toolInput(item) } as Part);
  };
  const end = (parts: Part[]) => {
    if (finished) return;
    finished = true;
    for (const part of parts) if (part.type === 'error') info.failure = (part.error as Error).message;
    closeParts();
    for (const part of parts) out.push(part);
    out.close();
    cleanup();
  };

  const handle = (note: ServerNotification) => {
    switch (note.method) {
      case 'item/started': {
        const item = note.params.item;
        if (item.type === 'agentMessage') openPart(partId(item.id), 'text');
        else if (item.type === 'reasoning') openPart(`${partId(item.id)}#r`, 'reasoning');
        else callTool(item);
        return;
      }
      case 'item/delta': {
        const reasoning = note.params.kind === 'reasoning';
        const id = reasoning ? `${partId(note.params.itemId)}#r` : partId(note.params.itemId);
        openPart(id, reasoning ? 'reasoning' : 'text');
        if (!reasoning && note.params.delta.trim()) answered = true;
        out.push({ type: reasoning ? 'reasoning-delta' : 'text-delta', id, text: note.params.delta } as Part);
        return;
      }
      case 'item/completed': {
        const item = note.params.item;
        if (item.type === 'toolCall') {
          callTool(item);
          const id = partId(item.id);
          toolsSinceStep = true;
          if (item.name === 'set_render_target' && item.status !== 'failed') mainFileSetByAgent(info.projectPath, item);
          if (item.name === 'rename_project' && item.status !== 'failed') renamedByAgent(info.projectId, item.output);
          out.push(
            item.status === 'failed'
              ? ({ type: 'tool-error', toolCallId: id, toolName: item.name, input: toolInput(item), error: item.output ?? '工具执行失败' } as Part)
              : ({ type: 'tool-result', toolCallId: id, toolName: item.name, input: toolInput(item), output: toolOutput(item) } as Part)
          );
          return;
        }
        const id = item.type === 'reasoning' ? `${partId(item.id)}#r` : partId(item.id);
        const streamedBefore = opened.has(id);
        openPart(id, item.type === 'reasoning' ? 'reasoning' : 'text');
        // 没有增量的条目（比如模型一次给完）整段补上。
        if (!streamedBefore && item.text) {
          out.push({ type: item.type === 'reasoning' ? 'reasoning-delta' : 'text-delta', id, text: item.text } as Part);
        }
        if (item.type === 'agentMessage' && item.text.trim()) answered = true;
        opened.delete(id);
        out.push({ type: item.type === 'reasoning' ? 'reasoning-end' : 'text-end', id } as Part);
        return;
      }
      case 'turn/completed': {
        // 最后一步没有回答（只调了工具）时不报 `stop`，免得 useAiAgent 当成空回复再追问。
        const finishReason = answered ? 'stop' : 'other';
        closeParts();
        finishStep(finishReason, note.params.usage);
        end([{ type: 'finish', finishReason, rawFinishReason: finishReason, totalUsage: toUsage(note.params.usage) } as Part]);
        return;
      }
      case 'turn/failed':
        end([{ type: 'error', error: new Error(note.params.message) } as Part]);
        return;
      case 'turn/interrupted':
        end([{ type: 'abort' } as Part]);
        return;
      default:
        return;
    }
  };

  const stopNotes = onAnyNotification((note) => {
    if (finished || !('threadId' in note.params) || note.params.threadId !== threadId) return;
    if (!note.method.startsWith('item/') && !note.method.startsWith('turn/')) return;
    if (!turnId) {
      early.push(note);
      return;
    }
    if ('turnId' in note.params && note.params.turnId !== turnId) return;
    handle(note);
  });
  const asking = new AbortController();
  const stopRequests = onServerRequest((request) => {
    if (request.method !== 'item/tool/requestUserInput' || request.params.threadId !== threadId) return;
    void askUser(request, partId(request.params.itemId), asking.signal);
  });
  // 内核中途退出时不会再有 turn/* 通知：在这里结束这一轮，收起提问卡片。会话在磁盘上，内核重启后能接着聊。
  const stopState = desktopBridge().onKernelState((state) => {
    if (finished || state.status === 'ready') return;
    asking.abort();
    end([{ type: 'error', error: new Error('内核意外退出，这一轮中断了。内核会自动重启，稍后可以接着聊。') } as Part]);
  });
  const interrupt = () => {
    asking.abort();
    void call('turn/interrupt', { threadId }).catch(() => undefined);
    // useAiAgent 停止时自己会结束读取；这里也收尾，免得卡在等通知上。
    end([{ type: 'abort' } as Part]);
  };
  signal.addEventListener('abort', interrupt, { once: true });
  function cleanup() {
    stopNotes();
    stopRequests();
    stopState();
    signal.removeEventListener('abort', interrupt);
  }

  if (signal.aborted) {
    interrupt();
    return { fullStream };
  }
  out.push({ type: 'start' } as Part);
  try {
    turnId = await startTurn(threadId, projectRoot, input, files, model.modelId);
  } catch (error) {
    end([{ type: 'error', error: new Error(describeStartError(error)) } as Part]);
    return { fullStream };
  }
  for (const note of early.splice(0)) {
    if ('turnId' in note.params && note.params.turnId !== turnId) continue;
    handle(note);
  }
  return { fullStream };
}
