import { wrapLanguageModel, type LanguageModelMiddleware } from 'ai';

type ResponsesModel = Parameters<typeof wrapLanguageModel>[0]['model'];
type ProviderOptions = NonNullable<Parameters<ResponsesModel['doGenerate']>[0]['providerOptions']>;

function withoutItemId(options: ProviderOptions | undefined): ProviderOptions | undefined {
  if (!options?.openai) return options;
  const openai = { ...options.openai };
  delete openai.itemId;
  return { ...options, openai };
}

const statelessResponsesMiddleware: LanguageModelMiddleware = {
  specificationVersion: 'v3',
  transformParams: async ({ params }) => {
    const openai = params.providerOptions?.openai ?? {};
    return {
      ...params,
      providerOptions: {
        ...params.providerOptions,
        openai: {
          ...openai,
          store: false,
          previousResponseId: undefined,
          conversation: undefined,
          // Tier IDs hide the actual model from the SDK's reasoning-model detection.
          include: [
            ...new Set([
              ...(Array.isArray(openai.include) ? openai.include : []),
              'reasoning.encrypted_content',
            ]),
          ],
        },
      },
      prompt: params.prompt.map((message) => {
        if (message.role !== 'assistant') return message;
        return {
          ...message,
          content: message.content
            .filter((part) => {
              if (part.type !== 'reasoning') return true;
              // Encrypted reasoning is self-contained. An ID/summary alone would
              // still require the gateway to retrieve a stored response.
              const encrypted = part.providerOptions?.openai?.reasoningEncryptedContent;
              return typeof encrypted === 'string' && encrypted.length > 0;
            })
            .map((part) =>
              part.type === 'reasoning'
                ? part
                : {
                    ...part,
                    providerOptions: withoutItemId(part.providerOptions),
                  }
            ),
        };
      }),
    };
  },
};

/**
 * The SDK defaults to store=true and serializes earlier tool calls as item_reference.
 * A relay's account pool (even behind one Provider/API key) cannot reliably resolve
 * those IDs. Apply this BEFORE serialization so the original text, tool arguments
 * and results remain in every request; deleting item_reference in fetch is too late.
 * Both streaming CAD turns and isolated generateText requests use this model.
 */
export function withStatelessOpenAiResponses(model: ResponsesModel): ResponsesModel {
  return wrapLanguageModel({ model, middleware: statelessResponsesMiddleware });
}
