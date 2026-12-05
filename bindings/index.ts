// 由 `cargo test -p innotitan-protocol` 生成，不要手改。

import type { AskAnswer } from "./AskAnswer";
import type { AskOption } from "./AskOption";
import type { AskQuestion } from "./AskQuestion";
import type { ClientCapabilities } from "./ClientCapabilities";
import type { ClientInfo } from "./ClientInfo";
import type { DeltaKind } from "./DeltaKind";
import type { Event } from "./Event";
import type { InitializeParams } from "./InitializeParams";
import type { InitializeResult } from "./InitializeResult";
import type { Item } from "./Item";
import type { RequestUserInputParams } from "./RequestUserInputParams";
import type { RequestUserInputResult } from "./RequestUserInputResult";
import type { RpcError } from "./RpcError";
import type { ServerInfo } from "./ServerInfo";
import type { StepTiming } from "./StepTiming";
import type { ThreadInfo } from "./ThreadInfo";
import type { ThreadListParams } from "./ThreadListParams";
import type { ThreadListResult } from "./ThreadListResult";
import type { ThreadResult } from "./ThreadResult";
import type { ThreadResumeParams } from "./ThreadResumeParams";
import type { ThreadResumeResult } from "./ThreadResumeResult";
import type { ThreadSetTierParams } from "./ThreadSetTierParams";
import type { ThreadStartParams } from "./ThreadStartParams";
import type { ThreadSummary } from "./ThreadSummary";
import type { TierInfo } from "./TierInfo";
import type { TiersListResult } from "./TiersListResult";
import type { ToolCallStatus } from "./ToolCallStatus";
import type { ToolImage } from "./ToolImage";
import type { TurnInterruptParams } from "./TurnInterruptParams";
import type { TurnInterruptResult } from "./TurnInterruptResult";
import type { TurnStartParams } from "./TurnStartParams";
import type { TurnStartResult } from "./TurnStartResult";
import type { TurnStatus } from "./TurnStatus";
import type { TurnView } from "./TurnView";
import type { Usage } from "./Usage";
import type { UserImage } from "./UserImage";
import type { UserInfo } from "./UserInfo";
import type { ValidateStepExportParams } from "./ValidateStepExportParams";
import type { ValidateStepExportResult } from "./ValidateStepExportResult";

export type { AskAnswer, AskOption, AskQuestion, ClientCapabilities, ClientInfo, DeltaKind, Event, InitializeParams, InitializeResult, Item, RequestUserInputParams, RequestUserInputResult, RpcError, ServerInfo, StepTiming, ThreadInfo, ThreadListParams, ThreadListResult, ThreadResult, ThreadResumeParams, ThreadResumeResult, ThreadSetTierParams, ThreadStartParams, ThreadSummary, TierInfo, TiersListResult, ToolCallStatus, ToolImage, TurnInterruptParams, TurnInterruptResult, TurnStartParams, TurnStartResult, TurnStatus, TurnView, Usage, UserImage, UserInfo, ValidateStepExportParams, ValidateStepExportResult };

/** app-server 的请求：方法名 → 参数和结果。 */
export type ClientRequests = {
  "initialize": { params: InitializeParams; result: InitializeResult };
  "tiers/list": { params: Record<string, never>; result: TiersListResult };
  "thread/start": { params: ThreadStartParams; result: ThreadResult };
  "thread/resume": { params: ThreadResumeParams; result: ThreadResumeResult };
  "thread/list": { params: ThreadListParams; result: ThreadListResult };
  "thread/setTier": { params: ThreadSetTierParams; result: ThreadResult };
  "turn/start": { params: TurnStartParams; result: TurnStartResult };
  "turn/interrupt": { params: TurnInterruptParams; result: TurnInterruptResult };
};

/** 服务端发给客户端的请求：方法名 → 参数和结果。 */
export type ServerRequests = {
  "item/tool/requestUserInput": { params: RequestUserInputParams; result: RequestUserInputResult };
  "item/tool/validateStepExport": { params: ValidateStepExportParams; result: ValidateStepExportResult };
};

/** 一轮对话中的通知：方法名同 Event，参数多一个 threadId。 */
export type ServerNotification = {
  [M in Event["method"]]: { method: M; params: Extract<Event, { method: M }>["params"] & { threadId: string } };
}[Event["method"]];
