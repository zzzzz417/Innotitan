import { streamText, type TextStreamPart, type ToolSet } from 'ai';

type StreamTextArgs = Parameters<typeof streamText>[0];
type StreamTextResult = {
  fullStream: AsyncIterable<TextStreamPart<ToolSet>>;
};
type AiStreamBaseArgs = {
  dynamicContext?: string;
};
type AiStreamArgs = StreamTextArgs & AiStreamBaseArgs;

declare global {
  // Test hook used by Playwright to provide deterministic streamed chunks.
  var __OPENSCAD_STUDIO_AI_STREAM_MOCK__:
    | ((options: AiStreamArgs) => StreamTextResult | Promise<StreamTextResult>)
    | undefined;
}

export async function startAiStream(options: AiStreamArgs): Promise<StreamTextResult> {
  const mock = globalThis.__OPENSCAD_STUDIO_AI_STREAM_MOCK__;
  if (mock) {
    return await mock(options);
  }
  const { dynamicContext: _dynamicContext, ...rest } = options;
  void _dynamicContext;
  return streamText({
    ...rest,
  } as StreamTextArgs);
}
