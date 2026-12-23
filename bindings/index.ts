// 由 `cargo test -p innotitan-protocol` 生成，不要手改。

import type { AccessSession } from "./AccessSession";
import type { AccountLoginCallbackParams } from "./AccountLoginCallbackParams";
import type { AccountLoginCallbackResult } from "./AccountLoginCallbackResult";
import type { AccountLoginCancelParams } from "./AccountLoginCancelParams";
import type { AccountLoginCancelResult } from "./AccountLoginCancelResult";
import type { AccountLoginCompletedNotification } from "./AccountLoginCompletedNotification";
import type { AccountLoginMode } from "./AccountLoginMode";
import type { AccountLoginProgressNotification } from "./AccountLoginProgressNotification";
import type { AccountLoginStartParams } from "./AccountLoginStartParams";
import type { AccountLoginStartResult } from "./AccountLoginStartResult";
import type { AccountLogoutResult } from "./AccountLogoutResult";
import type { AccountReadResult } from "./AccountReadResult";
import type { AccountSessionParams } from "./AccountSessionParams";
import type { AccountSessionResult } from "./AccountSessionResult";
import type { AccountUpdatedNotification } from "./AccountUpdatedNotification";
import type { AskAnswer } from "./AskAnswer";
import type { AskOption } from "./AskOption";
import type { AskQuestion } from "./AskQuestion";
import type { CancelRequestParams } from "./CancelRequestParams";
import type { ClientCapabilities } from "./ClientCapabilities";
import type { ClientInfo } from "./ClientInfo";
import type { DeltaKind } from "./DeltaKind";
import type { Event } from "./Event";
import type { InitializeParams } from "./InitializeParams";
import type { InitializeResult } from "./InitializeResult";
import type { Item } from "./Item";
import type { ModelingReportParams } from "./ModelingReportParams";
import type { ModelingReportResult } from "./ModelingReportResult";
import type { ProjectFileInfo } from "./ProjectFileInfo";
import type { ProjectFileReadParams } from "./ProjectFileReadParams";
import type { ProjectFileReadResult } from "./ProjectFileReadResult";
import type { ProjectFileWriteParams } from "./ProjectFileWriteParams";
import type { ProjectFileWriteResult } from "./ProjectFileWriteResult";
import type { ProjectFilesChangedNotification } from "./ProjectFilesChangedNotification";
import type { ProjectFilesListParams } from "./ProjectFilesListParams";
import type { ProjectFilesListResult } from "./ProjectFilesListResult";
import type { RenderCamera } from "./RenderCamera";
import type { RenderRunParams } from "./RenderRunParams";
import type { RenderRunResult } from "./RenderRunResult";
import type { RenderSnapshotParams } from "./RenderSnapshotParams";
import type { RenderSnapshotResult } from "./RenderSnapshotResult";
import type { RenderView } from "./RenderView";
import type { RequestUserInputParams } from "./RequestUserInputParams";
import type { RequestUserInputResult } from "./RequestUserInputResult";
import type { RpcError } from "./RpcError";
import type { ServerInfo } from "./ServerInfo";
import type { StepTiming } from "./StepTiming";
import type { ThreadDeleteParams } from "./ThreadDeleteParams";
import type { ThreadDeleteResult } from "./ThreadDeleteResult";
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

export type { AccessSession, AccountLoginCallbackParams, AccountLoginCallbackResult, AccountLoginCancelParams, AccountLoginCancelResult, AccountLoginCompletedNotification, AccountLoginMode, AccountLoginProgressNotification, AccountLoginStartParams, AccountLoginStartResult, AccountLogoutResult, AccountReadResult, AccountSessionParams, AccountSessionResult, AccountUpdatedNotification, AskAnswer, AskOption, AskQuestion, CancelRequestParams, ClientCapabilities, ClientInfo, DeltaKind, Event, InitializeParams, InitializeResult, Item, ModelingReportParams, ModelingReportResult, ProjectFileInfo, ProjectFileReadParams, ProjectFileReadResult, ProjectFileWriteParams, ProjectFileWriteResult, ProjectFilesChangedNotification, ProjectFilesListParams, ProjectFilesListResult, RenderCamera, RenderRunParams, RenderRunResult, RenderSnapshotParams, RenderSnapshotResult, RenderView, RequestUserInputParams, RequestUserInputResult, RpcError, ServerInfo, StepTiming, ThreadDeleteParams, ThreadDeleteResult, ThreadInfo, ThreadListParams, ThreadListResult, ThreadResult, ThreadResumeParams, ThreadResumeResult, ThreadSetTierParams, ThreadStartParams, ThreadSummary, TierInfo, TiersListResult, ToolCallStatus, ToolImage, TurnInterruptParams, TurnInterruptResult, TurnStartParams, TurnStartResult, TurnStatus, TurnView, Usage, UserImage, UserInfo, ValidateStepExportParams, ValidateStepExportResult };

/** app-server 的请求：方法名 → 参数和结果。 */
export type ClientRequests = {
  "initialize": { params: InitializeParams; result: InitializeResult };
  "tiers/list": { params: Record<string, never>; result: TiersListResult };
  "thread/start": { params: ThreadStartParams; result: ThreadResult };
  "thread/resume": { params: ThreadResumeParams; result: ThreadResumeResult };
  "thread/list": { params: ThreadListParams; result: ThreadListResult };
  "thread/setTier": { params: ThreadSetTierParams; result: ThreadResult };
  "thread/delete": { params: ThreadDeleteParams; result: ThreadDeleteResult };
  "turn/start": { params: TurnStartParams; result: TurnStartResult };
  "turn/interrupt": { params: TurnInterruptParams; result: TurnInterruptResult };
  "account/read": { params: Record<string, never>; result: AccountReadResult };
  "account/login/start": { params: AccountLoginStartParams; result: AccountLoginStartResult };
  "account/login/callback": { params: AccountLoginCallbackParams; result: AccountLoginCallbackResult };
  "account/login/cancel": { params: AccountLoginCancelParams; result: AccountLoginCancelResult };
  "account/logout": { params: Record<string, never>; result: AccountLogoutResult };
  "account/session": { params: AccountSessionParams; result: AccountSessionResult };
  "project/files/list": { params: ProjectFilesListParams; result: ProjectFilesListResult };
  "project/files/read": { params: ProjectFileReadParams; result: ProjectFileReadResult };
  "project/files/write": { params: ProjectFileWriteParams; result: ProjectFileWriteResult };
  "modeling/report": { params: ModelingReportParams; result: ModelingReportResult };
};

/** 服务端发给客户端的请求：方法名 → 参数和结果。 */
export type ServerRequests = {
  "item/tool/requestUserInput": { params: RequestUserInputParams; result: RequestUserInputResult };
  "item/tool/validateStepExport": { params: ValidateStepExportParams; result: ValidateStepExportResult };
  "render/run": { params: RenderRunParams; result: RenderRunResult };
  "render/snapshot": { params: RenderSnapshotParams; result: RenderSnapshotResult };
};

/** 一轮对话中的通知：方法名同 Event，参数多一个 threadId。 */
export type ThreadNotification = {
  [M in Event["method"]]: { method: M; params: Extract<Event, { method: M }>["params"] & { threadId: string } };
}[Event["method"]];

/** 服务端推的所有通知。 */
export type ServerNotification =
  | ThreadNotification
  | { method: "account/login/progress"; params: AccountLoginProgressNotification }
  | { method: "account/login/completed"; params: AccountLoginCompletedNotification }
  | { method: "account/updated"; params: AccountUpdatedNotification }
  | { method: "project/filesChanged"; params: ProjectFilesChangedNotification }
  | { method: "$/cancelRequest"; params: CancelRequestParams };
