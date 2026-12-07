import type { Message } from '@ui/types/aiChat';

const TOKEN_USAGE_BLOCK_PATTERN =
  /\n\n---\n`Tokens` total [^\n]+ \| input [^\n]+ \| output [^\n]+$/;

export function stripTokenUsageFromMessageContent(content: string): string {
  return content.replace(TOKEN_USAGE_BLOCK_PATTERN, '');
}

export function stripTokenUsageFromMessages(messages: Message[]): Message[] {
  return messages.map((message) => {
    if (message.type !== 'assistant') return message;

    const { webTokenUsage: _webTokenUsage, ...messageWithoutTokenUsage } = message as Message & {
      webTokenUsage?: unknown;
    };

    return {
      ...messageWithoutTokenUsage,
      content: stripTokenUsageFromMessageContent(message.content),
    } as Message;
  });
}
