const CONVERSATION_MODELS_KEY = 'innocad-ai-conversation-models';

type ConversationModels = Record<string, string>;

function readConversationModels(): ConversationModels {
  try {
    const raw = localStorage.getItem(CONVERSATION_MODELS_KEY);
    if (!raw) return {};

    const parsed = JSON.parse(raw) as unknown;
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return {};

    return Object.fromEntries(
      Object.entries(parsed).filter(
        (entry): entry is [string, string] =>
          entry[0].length > 0 && typeof entry[1] === 'string' && entry[1].length > 0
      )
    );
  } catch {
    return {};
  }
}

function writeConversationModels(models: ConversationModels): void {
  try {
    if (Object.keys(models).length === 0) {
      localStorage.removeItem(CONVERSATION_MODELS_KEY);
      return;
    }
    localStorage.setItem(CONVERSATION_MODELS_KEY, JSON.stringify(models));
  } catch (error) {
    console.warn('[conversationModelStore] Failed to persist conversation models:', error);
  }
}

export function getConversationModel(conversationId: string): string | null {
  return readConversationModels()[conversationId] ?? null;
}

export function setConversationModel(conversationId: string, model: string): void {
  writeConversationModels({
    ...readConversationModels(),
    [conversationId]: model,
  });
}

export function clearConversationModel(conversationId: string): void {
  const models = readConversationModels();
  if (!(conversationId in models)) return;
  delete models[conversationId];
  writeConversationModels(models);
}

export function moveConversationModel(fromConversationId: string, toConversationId: string): void {
  if (fromConversationId === toConversationId) return;

  const models = readConversationModels();
  const model = models[fromConversationId];
  if (!model) return;

  delete models[fromConversationId];
  models[toConversationId] = model;
  writeConversationModels(models);
}
