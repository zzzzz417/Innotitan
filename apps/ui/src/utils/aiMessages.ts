import type { ModelMessage } from 'ai';
import type {
  AttachmentStore,
  Message,
  ToolCallMessage,
  UserMessage,
  UserMessagePart,
  VisionSupport,
} from '../types/aiChat';

const HISTORICAL_IMAGE_UNAVAILABLE_TEXT = '[Historical image unavailable.]';
const MAX_CURRENT_TOOL_RESULT_CHARS = 20_000;
const MAX_HISTORICAL_TOOL_RESULT_CHARS = 8_000;
const MAX_FULL_CONVERSATION_TURNS = 8;
const MAX_HISTORICAL_TEXT_CHARS = 48_000;
const MAX_EARLIER_TURN_SUMMARY_CHARS = 6_000;
const MAX_SUMMARY_TURNS = 12;
const MAX_SUMMARY_SNIPPET_CHARS = 160;
const DEFAULT_CONTEXT_TOKEN_BUDGET = 96_000;
const DEFAULT_RESPONSE_RESERVE_TOKENS = 16_000;
const NATIVE_WEB_TOOL_NAMES = new Set(['web_search', 'google_search']);
/** Tool-result images replayed per model step; older captures become a text placeholder. */
export const MAX_REPLAYED_TOOL_RESULT_IMAGES = 2;
const PRUNED_TOOL_RESULT_IMAGE_TEXT =
  '[Earlier capture omitted to save context; a newer capture appears later in this conversation.]';

function isProviderExecutedWebTool(toolCall: ToolCallMessage): boolean {
  if (!NATIVE_WEB_TOOL_NAMES.has(toolCall.toolName)) return false;
  if (toolCall.toolName === 'google_search') return true;
  return Boolean(
    typeof toolCall.result === 'object' &&
    toolCall.result !== null &&
    'providerExecuted' in toolCall.result &&
    (toolCall.result as { providerExecuted?: unknown }).providerExecuted === true
  );
}

interface ConversationTurn {
  messages: Message[];
  sourceIndex: number;
}

interface ModelMessageConversionOptions {
  allowImageData: boolean;
  historical: boolean;
}

function truncateToolResult(value: string, maxChars: number): string {
  if (value.length <= maxChars) return value;
  return `${value.slice(0, maxChars)}\n\n[Historical tool result truncated.]`;
}

export function parseImageDataUrl(
  value: unknown
): { data: string; mediaType: `image/${string}` } | null {
  if (typeof value !== 'string') return null;
  const match = /^data:(image\/[a-z0-9.+-]+);base64,([a-z0-9+/_-]+={0,2})$/i.exec(value);
  if (!match) return null;
  return {
    data: match[2].replace(/-/g, '+').replace(/_/g, '/'),
    mediaType: match[1].toLowerCase() as `image/${string}`,
  };
}

export function getImageDataUrlFromResult(result: unknown): string | null {
  if (typeof result === 'string') {
    if (parseImageDataUrl(result)) return result;
    try {
      return getImageDataUrlFromResult(JSON.parse(result) as unknown);
    } catch {
      return null;
    }
  }

  if (typeof result !== 'object' || result === null || !('image_data_url' in result)) {
    return null;
  }
  const dataUrl = (result as { image_data_url?: unknown }).image_data_url;
  return typeof dataUrl === 'string' && parseImageDataUrl(dataUrl) ? dataUrl : null;
}

export function getImageDimensionsFromResult(
  result: unknown
): { width: number; height: number } | null {
  if (typeof result === 'string') {
    try {
      return getImageDimensionsFromResult(JSON.parse(result) as unknown);
    } catch {
      return null;
    }
  }

  if (typeof result !== 'object' || result === null) return null;
  const { width, height } = result as { width?: unknown; height?: unknown };
  if (
    typeof width !== 'number' ||
    !Number.isFinite(width) ||
    width <= 0 ||
    typeof height !== 'number' ||
    !Number.isFinite(height) ||
    height <= 0
  ) {
    return null;
  }

  return { width, height };
}

export function toolResultToOutput(
  result: unknown,
  options: { allowImageData?: boolean; maxChars?: number } = {}
) {
  const dataUrl = getImageDataUrlFromResult(result);
  const parsedImage = parseImageDataUrl(dataUrl);
  if (parsedImage && options.allowImageData !== false) {
    return {
      type: 'content' as const,
      value: [
        {
          type: 'image-data' as const,
          data: parsedImage.data,
          mediaType: parsedImage.mediaType,
        },
        { type: 'text' as const, text: 'Screenshot captured successfully.' },
      ],
    };
  }

  if (parsedImage) {
    const dimensions = getImageDimensionsFromResult(result);
    return {
      type: 'text' as const,
      value: JSON.stringify({
        image_omitted: true,
        ...(dimensions ?? {}),
      }),
    };
  }

  let sanitizedResult = result;
  if (typeof result === 'object' && result !== null) {
    const entries = Object.entries(result as Record<string, unknown>).filter(
      ([key]) =>
        !key.startsWith('__') &&
        key !== 'image_data_url' &&
        key !== 'image_asset_id' &&
        key !== 'image_mime_type'
    );
    const imageUnavailable =
      'image_data_url' in result || 'image_asset_id' in result || 'image_mime_type' in result;
    sanitizedResult = {
      ...Object.fromEntries(entries),
      ...(imageUnavailable ? { image_unavailable: true } : {}),
    };
  }

  return {
    type: 'text' as const,
    value: truncateToolResult(
      typeof sanitizedResult === 'string' ? sanitizedResult : JSON.stringify(sanitizedResult),
      options.maxChars ?? MAX_CURRENT_TOOL_RESULT_CHARS
    ),
  };
}

function groupMessagesIntoTurns(messages: Message[]): ConversationTurn[] {
  const turns: ConversationTurn[] = [];
  let currentMessages: Message[] = [];

  for (const message of messages) {
    if (message.type === 'user' && currentMessages.length > 0) {
      turns.push({ messages: currentMessages, sourceIndex: turns.length });
      currentMessages = [];
    }
    currentMessages.push(message);
  }

  if (currentMessages.length > 0) {
    turns.push({ messages: currentMessages, sourceIndex: turns.length });
  }

  return turns;
}

function turnProducedOutput(turn: ConversationTurn): boolean {
  return turn.messages.some(
    (message) =>
      (message.type === 'assistant' && message.content.trim().length > 0) ||
      (message.type === 'tool-call' && message.state !== 'pending')
  );
}

function userTurnSignature(turn: ConversationTurn): string | null {
  const [first] = turn.messages;
  if (first?.type !== 'user') return null;
  const text = first.parts
    .flatMap((part) => (part.type === 'text' ? [part.text] : []))
    .join('\n')
    .normalize('NFKC')
    .replace(/\s+/g, ' ')
    .trim();
  const images = first.parts
    .flatMap((part) => (part.type === 'image' ? [part.attachmentId] : []))
    .sort();
  return JSON.stringify([text, images]);
}

/**
 * A failed turn that produced nothing and was immediately resent with the same request is a
 * retry, not new intent. Only the last copy is replayed, so the model does not see the same
 * instruction several times. The transcript itself keeps every message.
 */
function withoutResentFailedTurns(turns: ConversationTurn[]): ConversationTurn[] {
  const kept: ConversationTurn[] = [];
  let nextSignature: string | null = null;
  for (let index = turns.length - 1; index >= 0; index -= 1) {
    const turn = turns[index];
    const signature = userTurnSignature(turn);
    const isLatest = index === turns.length - 1;
    if (!isLatest && signature !== null && signature === nextSignature && !turnProducedOutput(turn))
      continue;
    kept.unshift(turn);
    nextSignature = signature;
  }
  return kept;
}

function isImageToolOutputItem(item: unknown): boolean {
  if (typeof item !== 'object' || item === null) return false;
  const { type, mediaType } = item as { type?: unknown; mediaType?: unknown };
  if (type === 'image-data' || type === 'image-url' || type === 'image-file-id') return true;
  return (
    (type === 'media' || type === 'file-data' || type === 'file-url') &&
    typeof mediaType === 'string' &&
    mediaType.toLowerCase().startsWith('image/')
  );
}

/**
 * Keep only the newest tool-result images in a step request. Every step replays the whole
 * turn, so each earlier screenshot would otherwise be uploaded again on every later step.
 * Only image items inside tool results are replaced; messages, tool-call/result pairing,
 * reasoning parts and user reference images are left untouched. Returns the input array
 * when nothing needs pruning.
 */
function countToolResultImages(message: ModelMessage): number {
  if (message.role !== 'tool' || !Array.isArray(message.content)) return 0;
  let count = 0;
  for (const part of message.content) {
    if (
      part.type !== 'tool-result' ||
      part.output.type !== 'content' ||
      !Array.isArray(part.output.value)
    )
      continue;
    count += part.output.value.filter((item) => isImageToolOutputItem(item)).length;
  }
  return count;
}

export function pruneToolResultImages(
  messages: ModelMessage[],
  keepLatest = MAX_REPLAYED_TOOL_RESULT_IMAGES
): ModelMessage[] {
  if (!Array.isArray(messages)) return messages;
  let remaining = Math.max(0, keepLatest);
  let changed = false;
  const pruned = [...messages];
  // The newest tool message holds the results the model is about to read: it keeps every image
  // it asked for (parallel captures included), and those count against the budget for older ones.
  let latestToolIndex = -1;
  for (let index = pruned.length - 1; index >= 0; index -= 1) {
    if (pruned[index].role === 'tool') {
      latestToolIndex = index;
      break;
    }
  }
  if (latestToolIndex >= 0) {
    remaining = Math.max(0, remaining - countToolResultImages(pruned[latestToolIndex]));
  }
  for (let messageIndex = latestToolIndex - 1; messageIndex >= 0; messageIndex -= 1) {
    const message = pruned[messageIndex];
    if (message.role !== 'tool' || !Array.isArray(message.content)) continue;
    let messageChanged = false;
    const content = [...message.content];
    for (let partIndex = content.length - 1; partIndex >= 0; partIndex -= 1) {
      const part = content[partIndex];
      if (
        part.type !== 'tool-result' ||
        part.output.type !== 'content' ||
        !Array.isArray(part.output.value)
      )
        continue;
      let partChanged = false;
      const value = [...part.output.value];
      for (let itemIndex = value.length - 1; itemIndex >= 0; itemIndex -= 1) {
        if (!isImageToolOutputItem(value[itemIndex])) continue;
        if (remaining > 0) {
          remaining -= 1;
          continue;
        }
        value[itemIndex] = { type: 'text', text: PRUNED_TOOL_RESULT_IMAGE_TEXT };
        partChanged = true;
      }
      if (!partChanged) continue;
      content[partIndex] = { ...part, output: { ...part.output, value } };
      messageChanged = true;
    }
    if (!messageChanged) continue;
    pruned[messageIndex] = { ...message, content };
    changed = true;
  }
  return changed ? pruned : messages;
}

function turnContainsAvailableImage(turn: ConversationTurn, attachments: AttachmentStore): boolean {
  return turn.messages.some((message) => {
    if (message.type === 'user') {
      return message.parts.some((part) => {
        if (part.type !== 'image') return false;
        const attachment = attachments[part.attachmentId];
        return attachment?.status === 'ready' && Boolean(attachment.normalizedData);
      });
    }

    return (
      message.type === 'tool-call' &&
      message.state === 'completed' &&
      getImageDataUrlFromResult(message.result) !== null
    );
  });
}

function getImageEnabledTurnIndexes(
  turns: ConversationTurn[],
  attachments: AttachmentStore
): Set<number> {
  const enabledIndexes = new Set<number>();
  if (turns.length === 0) return enabledIndexes;

  const latestTurnIndex = turns.length - 1;
  enabledIndexes.add(latestTurnIndex);

  for (let index = latestTurnIndex - 1; index >= 0; index -= 1) {
    if (turnContainsAvailableImage(turns[index], attachments)) {
      enabledIndexes.add(index);
      break;
    }
  }

  return enabledIndexes;
}

function getHistoricalToolMetadata(toolCall: ToolCallMessage): Record<string, unknown> {
  const args = toolCall.args ?? {};

  if (toolCall.toolName === 'apply_edit') {
    return {
      ...(typeof args.file_path === 'string' ? { file_path: args.file_path } : {}),
      ...(typeof args.old_string === 'string' ? { old_string_chars: args.old_string.length } : {}),
      ...(typeof args.new_string === 'string' ? { new_string_chars: args.new_string.length } : {}),
    };
  }

  if (toolCall.toolName === 'replace_file') {
    return {
      ...(typeof args.file_path === 'string' ? { file_path: args.file_path } : {}),
      ...(typeof args.new_content === 'string'
        ? { new_content_chars: args.new_content.length }
        : {}),
    };
  }

  if (toolCall.toolName === 'create_file') {
    return {
      ...(typeof args.file_path === 'string' ? { file_path: args.file_path } : {}),
      ...(typeof args.content === 'string' ? { content_chars: args.content.length } : {}),
    };
  }

  if (toolCall.toolName === 'update_design_state') {
    const state = args as Record<string, unknown>;
    return {
      taskMode: state.taskMode,
      objective:
        typeof state.objective === 'string' ? compactSummarySnippet(state.objective) : undefined,
      constraintCount: Array.isArray(state.constraints) ? state.constraints.length : 0,
      parameterCount: Array.isArray(state.parameters) ? state.parameters.length : 0,
      componentCount: Array.isArray(state.components) ? state.components.length : 0,
      referenceImageCount: Array.isArray(state.referenceImages) ? state.referenceImages.length : 0,
    };
  }

  return args;
}

function summarizeHistoricalToolCall(toolCall: ToolCallMessage): string | null {
  const metadata = getHistoricalToolMetadata(toolCall);
  const path = typeof metadata.file_path === 'string' ? ` for ${metadata.file_path}` : '';
  const state = toolCall.state === 'completed' ? 'completed' : toolCall.state;
  const error = toolCall.errorText ? ` Error: ${compactSummarySnippet(toolCall.errorText)}` : '';

  if (toolCall.toolName === 'apply_edit') {
    const oldChars = metadata.old_string_chars;
    const newChars = metadata.new_string_chars;
    const payloadSummary =
      typeof oldChars === 'number' && typeof newChars === 'number'
        ? `${oldChars} source characters were replaced with ${newChars} characters`
        : 'the source payload is unavailable';
    return `[Historical tool activity: apply_edit ${state}${path}; ${payloadSummary}.${error}]`;
  }

  if (toolCall.toolName === 'replace_file') {
    const contentChars = metadata.new_content_chars;
    const payloadSummary =
      typeof contentChars === 'number'
        ? `the ${contentChars}-character source payload was omitted`
        : 'the source payload is unavailable';
    return `[Historical tool activity: replace_file ${state}${path}; ${payloadSummary}.${error}]`;
  }

  if (toolCall.toolName === 'create_file') {
    const contentChars = metadata.content_chars;
    const payloadSummary =
      typeof contentChars === 'number'
        ? `the ${contentChars}-character source payload was omitted`
        : 'the source payload is unavailable';
    return `[Historical tool activity: create_file ${state}${path}; ${payloadSummary}.${error}]`;
  }

  return null;
}

function formatHistoricalToolSize(metadata: Record<string, unknown>): string {
  const oldChars = metadata.old_string_chars;
  const newChars = metadata.new_string_chars;
  if (typeof oldChars === 'number' && typeof newChars === 'number') {
    return `${oldChars}→${newChars} chars`;
  }

  const contentChars =
    typeof metadata.new_content_chars === 'number'
      ? metadata.new_content_chars
      : metadata.content_chars;
  return typeof contentChars === 'number' ? `${contentChars} chars` : '';
}

function convertMessagesToModelMessages(
  messages: Message[],
  attachments: AttachmentStore,
  options: ModelMessageConversionOptions
): ModelMessage[] {
  const modelMessages: ModelMessage[] = [];
  let pendingToolCalls: Array<{
    toolCallId: string;
    toolName: string;
    input: unknown;
  }> = [];
  let pendingToolResults: Array<{ toolCallId: string; toolName: string; result: unknown }> = [];
  let pendingStepIndex: number | undefined;

  const flushPendingToolMessages = () => {
    if (pendingToolCalls.length === 0) return;

    modelMessages.push({
      role: 'assistant' as const,
      content: pendingToolCalls.map((tc) => ({
        type: 'tool-call' as const,
        toolCallId: tc.toolCallId,
        toolName: tc.toolName,
        input: tc.input,
      })),
    });
    modelMessages.push({
      role: 'tool' as const,
      content: pendingToolResults.map((tr) => ({
        type: 'tool-result' as const,
        toolCallId: tr.toolCallId,
        toolName: tr.toolName,
        output: toolResultToOutput(tr.result, {
          allowImageData: options.allowImageData,
          maxChars: options.historical
            ? MAX_HISTORICAL_TOOL_RESULT_CHARS
            : MAX_CURRENT_TOOL_RESULT_CHARS,
        }),
      })),
    });
    pendingToolCalls = [];
    pendingToolResults = [];
    pendingStepIndex = undefined;
  };

  for (const msg of messages) {
    if (msg.type === 'user') {
      flushPendingToolMessages();
      modelMessages.push({
        role: 'user' as const,
        content: userMessagePartsToModelContent(msg, attachments, options.allowImageData),
      });
    } else if (msg.type === 'assistant') {
      flushPendingToolMessages();
      if (!msg.content.trim()) continue;
      modelMessages.push({
        role: 'assistant' as const,
        content: [{ type: 'text' as const, text: msg.content }],
      });
    } else if (msg.type === 'tool-call' && msg.state !== 'pending') {
      const toolCall = msg as ToolCallMessage;
      // Provider-hosted search executes entirely inside one upstream turn. Replaying its tool
      // internals as a normal client function call is invalid across providers; the final answer's
      // bounded source list retains the useful evidence for later turns.
      if (options.historical && isProviderExecutedWebTool(toolCall)) continue;
      // The latest complete design state is injected separately as authoritative structured
      // context. Replaying an assistant-style activity summary is redundant and can be echoed
      // verbatim into the next user-visible answer by weaker models.
      if (options.historical && toolCall.toolName === 'update_design_state') continue;
      const historicalSummary = options.historical ? summarizeHistoricalToolCall(toolCall) : null;
      if (historicalSummary) {
        flushPendingToolMessages();
        modelMessages.push({
          role: 'assistant' as const,
          content: [{ type: 'text' as const, text: historicalSummary }],
        });
        continue;
      }
      if (
        pendingToolCalls.length > 0 &&
        pendingStepIndex !== undefined &&
        toolCall.stepIndex !== undefined &&
        toolCall.stepIndex !== pendingStepIndex
      ) {
        flushPendingToolMessages();
      }
      pendingStepIndex = toolCall.stepIndex;
      pendingToolCalls.push({
        toolCallId: toolCall.toolCallId,
        toolName: toolCall.toolName,
        input: toolCall.args || {},
      });
      pendingToolResults.push({
        toolCallId: toolCall.toolCallId,
        toolName: toolCall.toolName,
        result:
          toolCall.state === 'completed'
            ? toolCall.result
            : {
                status: toolCall.state,
                error: toolCall.errorText ?? 'Tool execution did not complete.',
              },
      });
    }
  }

  flushPendingToolMessages();

  return modelMessages;
}

function countModelMessageTextChars(value: unknown): number {
  if (typeof value === 'string') return value.length;
  if (Array.isArray(value)) {
    return value.reduce((total, item) => total + countModelMessageTextChars(item), 0);
  }
  if (typeof value !== 'object' || value === null) return 0;

  const record = value as Record<string, unknown>;
  if (record.type === 'image') {
    return Object.entries(record).reduce(
      (total, [entryKey, entryValue]) =>
        entryKey === 'image' ? total : total + countModelMessageTextChars(entryValue),
      0
    );
  }
  if (record.type === 'image-data') {
    return Object.entries(record).reduce(
      (total, [entryKey, entryValue]) =>
        entryKey === 'data' ? total : total + countModelMessageTextChars(entryValue),
      0
    );
  }

  return Object.entries(value).reduce(
    (total, [, entryValue]) => total + countModelMessageTextChars(entryValue),
    0
  );
}

function compactSummarySnippet(value: string): string {
  const normalized = value.replace(/\s+/g, ' ').trim();
  if (normalized.length <= MAX_SUMMARY_SNIPPET_CHARS) return normalized;
  return `${normalized.slice(0, MAX_SUMMARY_SNIPPET_CHARS - 1)}…`;
}

function summarizeTurn(turn: ConversationTurn): string {
  const userText = turn.messages
    .filter((message): message is UserMessage => message.type === 'user')
    .flatMap((message) =>
      message.parts.flatMap((part) => (part.type === 'text' ? [part.text] : []))
    )
    .join(' ');
  const assistantText = turn.messages
    .filter((message) => message.type === 'assistant')
    .map((message) => message.content)
    .join(' ');
  const images = turn.messages
    .filter((message): message is UserMessage => message.type === 'user')
    .flatMap((message) =>
      message.parts.flatMap((part) =>
        part.type === 'image' ? [`${part.filename} (${part.width}x${part.height})`] : []
      )
    );
  const tools = turn.messages
    .filter((message): message is ToolCallMessage => message.type === 'tool-call')
    .map((toolCall) => {
      const input = getHistoricalToolMetadata(toolCall);
      const path = typeof input.file_path === 'string' ? `:${input.file_path}` : '';
      const sizeMetadata = formatHistoricalToolSize(input);
      return `${toolCall.toolName}${path}(${toolCall.state}${sizeMetadata ? `,${sizeMetadata}` : ''})`;
    });

  const details = [
    userText ? `user="${compactSummarySnippet(userText)}"` : '',
    assistantText ? `assistant="${compactSummarySnippet(assistantText)}"` : '',
    images.length > 0 ? `images=${compactSummarySnippet(images.join(', '))}` : '',
    tools.length > 0 ? `tools=${compactSummarySnippet(tools.join(', '))}` : '',
  ].filter(Boolean);

  return `- Turn ${turn.sourceIndex + 1}: ${details.join('; ') || 'no replayable text'}`;
}

function buildEarlierTurnsSummary(turns: ConversationTurn[], maxChars: number): string {
  if (turns.length === 0 || maxChars <= 0) return '';

  const selectedTurns =
    turns.length <= MAX_SUMMARY_TURNS
      ? turns
      : [...turns.slice(0, 2), ...turns.slice(-(MAX_SUMMARY_TURNS - 2))];
  const omittedMiddleCount = turns.length - selectedTurns.length;
  const lines = [
    `[Earlier conversation summary: ${turns.length} complete turn${turns.length === 1 ? '' : 's'} compacted.]`,
    ...selectedTurns.slice(0, 2).map(summarizeTurn),
    ...(omittedMiddleCount > 0
      ? [`- ${omittedMiddleCount} middle turn${omittedMiddleCount === 1 ? '' : 's'} omitted.`]
      : []),
    ...selectedTurns.slice(2).map(summarizeTurn),
  ];
  const summary = lines.join('\n');
  if (summary.length <= maxChars) return summary;
  if (maxChars <= 1) return '…'.slice(0, maxChars);
  return `${summary.slice(0, maxChars - 1).trimEnd()}…`;
}

export function messagesToModelMessages(
  messages: Message[],
  attachments: AttachmentStore,
  options: {
    contextWindowTokens?: number;
    reserveOutputTokens?: number;
    forceCompact?: boolean;
  } = {}
): ModelMessage[] {
  const turns = withoutResentFailedTurns(groupMessagesIntoTurns(messages));
  if (turns.length === 0) return [];

  const latestTurnIndex = turns.length - 1;
  const imageEnabledTurnIndexes = getImageEnabledTurnIndexes(turns, attachments);
  const convertedTurns = turns.map((turn, index) =>
    convertMessagesToModelMessages(turn.messages, attachments, {
      allowImageData: imageEnabledTurnIndexes.has(index),
      historical: index !== latestTurnIndex,
    })
  );

  const historicalTextChars = convertedTurns
    .slice(0, latestTurnIndex)
    .reduce((total, turn) => total + countModelMessageTextChars(turn), 0);
  const estimateTokens = (value: unknown): number =>
    Math.ceil(countModelMessageTextChars(value) / 4);
  const contextWindowTokens = options.contextWindowTokens ?? DEFAULT_CONTEXT_TOKEN_BUDGET;
  const reserveOutputTokens = options.reserveOutputTokens ?? DEFAULT_RESPONSE_RESERVE_TOKENS;
  const estimatedTokens = convertedTurns.reduce((total, turn) => total + estimateTokens(turn), 0);
  const tokenBudgetExceeded =
    estimatedTokens > Math.max(1, contextWindowTokens - reserveOutputTokens);
  const shouldReserveSummary =
    options.forceCompact === true ||
    turns.length > MAX_FULL_CONVERSATION_TURNS ||
    historicalTextChars > MAX_HISTORICAL_TEXT_CHARS ||
    tokenBudgetExceeded;
  const tokenCharBudget = Math.max(4_000, (contextWindowTokens - reserveOutputTokens) * 4);
  const fullTurnBudget = shouldReserveSummary
    ? Math.min(
        MAX_HISTORICAL_TEXT_CHARS - MAX_EARLIER_TURN_SUMMARY_CHARS,
        Math.max(1_000, tokenCharBudget - MAX_EARLIER_TURN_SUMMARY_CHARS)
      )
    : Math.min(MAX_HISTORICAL_TEXT_CHARS, tokenCharBudget);

  let retainedStartIndex = latestTurnIndex;
  let retainedHistoricalChars = 0;
  let retainedHistoricalTurns = 0;
  for (let index = latestTurnIndex - 1; index >= 0; index -= 1) {
    if (retainedHistoricalTurns >= MAX_FULL_CONVERSATION_TURNS - 1) break;
    const turnChars = countModelMessageTextChars(convertedTurns[index]);
    if (retainedHistoricalChars + turnChars > fullTurnBudget) break;
    retainedHistoricalChars += turnChars;
    retainedHistoricalTurns += 1;
    retainedStartIndex = index;
  }

  const replay: ModelMessage[] = [];
  if (retainedStartIndex > 0) {
    const summary = buildEarlierTurnsSummary(
      turns.slice(0, retainedStartIndex),
      Math.min(MAX_EARLIER_TURN_SUMMARY_CHARS, MAX_HISTORICAL_TEXT_CHARS - retainedHistoricalChars)
    );
    if (summary) {
      replay.push({
        role: 'user',
        content: [{ type: 'text', text: summary }],
      });
    }
  }

  for (let index = retainedStartIndex; index < convertedTurns.length; index += 1) {
    replay.push(...convertedTurns[index]);
  }

  return replay;
}

export function messagesContainImages(messages: Message[], attachments?: AttachmentStore): boolean {
  if (attachments) {
    return messagesToModelMessages(messages, attachments).some((message) => {
      if (!Array.isArray(message.content)) return false;
      return message.content.some((contentPart) => {
        const part = contentPart as {
          type?: unknown;
          output?: { type?: unknown; value?: unknown };
        };
        if (part.type === 'image') return true;
        if (
          part.type !== 'tool-result' ||
          part.output?.type !== 'content' ||
          !Array.isArray(part.output.value)
        ) {
          return false;
        }
        return part.output.value.some(
          (item) =>
            typeof item === 'object' &&
            item !== null &&
            'type' in item &&
            item.type === 'image-data'
        );
      });
    });
  }

  return messages.some((message) => {
    if (message.type === 'user') {
      return message.parts.some((part) => part.type === 'image');
    }

    if (message.type !== 'tool-call' || message.state !== 'completed') {
      return false;
    }

    return getImageDataUrlFromResult(message.result) !== null;
  });
}

function userMessagePartsToModelContent(
  message: UserMessage,
  attachments: AttachmentStore,
  allowImageData: boolean
) {
  const parts: Array<
    { type: 'text'; text: string } | { type: 'image'; image: string; mediaType?: string }
  > = [];
  let hasUnavailableImage = false;

  for (const part of message.parts) {
    if (part.type === 'text') {
      if (part.text.trim()) {
        parts.push({ type: 'text', text: part.text });
      }
      continue;
    }

    if (!allowImageData) {
      parts.push({
        type: 'text',
        text: `[Earlier reference image omitted from context: "${part.filename}" (${part.width}x${part.height}). Reattach it if exact visual details are needed.]`,
      });
      continue;
    }

    const attachment = attachments[part.attachmentId];
    if (!attachment?.normalizedData || attachment.status !== 'ready') {
      hasUnavailableImage = true;
      continue;
    }

    parts.push({
      type: 'image',
      image: attachment.normalizedData,
      mediaType: attachment.normalizedMimeType,
    });
  }

  if (hasUnavailableImage) {
    parts.push({ type: 'text', text: HISTORICAL_IMAGE_UNAVAILABLE_TEXT });
  }

  if (parts.length === 0) {
    return [{ type: 'text' as const, text: '' }];
  }

  return parts;
}

export function getVisionSupportForModelId(modelId: string): VisionSupport {
  const normalized = modelId.toLowerCase();

  if (normalized.startsWith('claude')) {
    return 'yes';
  }

  if (
    normalized.startsWith('gpt-4o') ||
    normalized.startsWith('gpt-5') ||
    normalized.startsWith('o1') ||
    normalized.startsWith('o3')
  ) {
    return 'yes';
  }

  if (normalized.includes('text-only') || normalized.includes('completion')) {
    return 'no';
  }

  return 'unknown';
}

export function hasVisionParts(parts: UserMessagePart[]): boolean {
  return parts.some((part) => part.type === 'image');
}
