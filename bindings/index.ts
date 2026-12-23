// 由 `cargo test -p innotitan-protocol` 生成，不要手改。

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
import type { ModelInfo } from "./ModelInfo";
import type { ModelingReportParams } from "./ModelingReportParams";
import type { ModelingReportResult } from "./ModelingReportResult";
import type { ModelsListResult } from "./ModelsListResult";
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
import type { ThreadStartParams } from "./ThreadStartParams";
import type { ThreadSummary } from "./ThreadSummary";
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
import type { ValidateStepExportParams } from "./ValidateStepExportParams";
import type { ValidateStepExportResult } from "./ValidateStepExportResult";

export type { AskAnswer, AskOption, AskQuestion, CancelRequestParams, ClientCapabilities, ClientInfo, DeltaKind, Event, InitializeParams, InitializeResult, Item, ModelInfo, ModelingReportParams, ModelingReportResult, ModelsListResult, ProjectFileInfo, ProjectFileReadParams, ProjectFileReadResult, ProjectFileWriteParams, ProjectFileWriteResult, ProjectFilesChangedNotification, ProjectFilesListParams, ProjectFilesListResult, RenderCamera, RenderRunParams, RenderRunResult, RenderSnapshotParams, RenderSnapshotResult, RenderView, RequestUserInputParams, RequestUserInputResult, RpcError, ServerInfo, StepTiming, ThreadDeleteParams, ThreadDeleteResult, ThreadInfo, ThreadListParams, ThreadListResult, ThreadResult, ThreadResumeParams, ThreadResumeResult, ThreadStartParams, ThreadSummary, ToolCallStatus, ToolImage, TurnInterruptParams, TurnInterruptResult, TurnStartParams, TurnStartResult, TurnStatus, TurnView, Usage, UserImage, ValidateStepExportParams, ValidateStepExportResult };

/** app-server 的请求：方法名 → 参数和结果。 */
export type ClientRequests = {
  "initialize": { params: InitializeParams; result: InitializeResult };
  "models/list": { params: Record<string, never>; result: ModelsListResult };
  "thread/start": { params: ThreadStartParams; result: ThreadResult };
  "thread/resume": { params: ThreadResumeParams; result: ThreadResumeResult };
  "thread/list": { params: ThreadListParams; result: ThreadListResult };
  "thread/delete": { params: ThreadDeleteParams; result: ThreadDeleteResult };
  "turn/start": { params: TurnStartParams; result: TurnStartResult };
  "turn/interrupt": { params: TurnInterruptParams; result: TurnInterruptResult };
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
  | { method: "project/filesChanged"; params: ProjectFilesChangedNotification }
  | { method: "$/cancelRequest"; params: CancelRequestParams };
