//! 把模型、渲染器和会话存储接到一起：开新对话、恢复对话、每轮结束后落盘。
//! `exec` 和 `app-server` 共用。

use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use innotitan_protocol::Event;
use tokio_util::sync::CancellationToken;

use crate::agent::{Agent, AgentConfig, RetryPolicy, Thread, TurnOutcome, new_id};
use crate::history::{ContextBudget, TurnStatus};
use crate::project::Project;
use crate::render::Renderer;
use crate::anthropic::Direct;
use crate::model::{ModelClient, ModelError};
use crate::session::{SessionError, SessionStore, StoredThread};
use crate::limits::{DEFAULT_MAX_AGENT_STEPS, ToolLimits};
use crate::models::{DEFAULT_MODEL, ModelCatalog, ModelInfo};
use crate::modeling::storage::ModelingStore;
use crate::tools::Toolbox;
use crate::tools::reference::ReferenceImage;

#[derive(Debug, thiserror::Error)]
pub enum RuntimeError {
    #[error("{0}")]
    Model(#[from] ModelError),
    #[error("{0}")]
    Session(#[from] SessionError),
    #[error("打开项目 {0} 失败：{1}")]
    Project(String, String),
}

pub struct Runtime {
    client: ModelClient,
    catalog: ModelCatalog,
    renderer: Arc<Renderer>,
    store: SessionStore,
    /// 内核数据目录（`~/.innotitan`）。
    home: PathBuf,
}

impl Runtime {
    pub fn new(direct: Direct, renderer: Renderer, home: &Path) -> Result<Self, RuntimeError> {
        Ok(Self {
            client: ModelClient::new(direct, ModelInfo::unknown(DEFAULT_MODEL))?,
            catalog: ModelCatalog::default(),
            renderer: Arc::new(renderer),
            store: SessionStore::new(home),
            home: home.to_path_buf(),
        })
    }

    /// 内核数据目录。
    pub fn home(&self) -> &Path {
        &self.home
    }

    pub fn renderer(&self) -> &Renderer {
        &self.renderer
    }

    pub fn store(&self) -> &SessionStore {
        &self.store
    }

    /// 能选的模型，第一个是默认的。
    pub async fn models(&self) -> Vec<ModelInfo> {
        self.catalog.list(&self.client.http, &self.client.direct).await
    }

    /// 没从模型服务取到列表，[`Runtime::models`] 给的是内置的。
    pub fn models_are_builtin(&self) -> bool {
        self.catalog.is_builtin()
    }

    /// 用户选的模型，ID 不在列表里也行。
    pub fn model(&self, id: &str) -> ModelInfo {
        self.catalog.find(id)
    }

    /// 算上 auth.json 里的 `images` 设置。
    pub fn supports_images(&self, model: &ModelInfo) -> bool {
        self.client.direct.supports_images(model)
    }

    /// `id` 给了就用它，没给用默认的。先取一次列表，才知道模型的能力。
    async fn pick(&self, id: Option<&str>) -> ModelInfo {
        let models = self.models().await;
        match id {
            Some(id) => self.model(id),
            None => models.into_iter().next().unwrap_or_else(|| ModelInfo::unknown(DEFAULT_MODEL)),
        }
    }

    fn agent(&self, project_root: &Path, model: ModelInfo, thread: Thread) -> Result<Agent, RuntimeError> {
        let project = Project::open(project_root)
            .map_err(|e| RuntimeError::Project(project_root.display().to_string(), e.to_string()))?;
        let config = AgentConfig {
            max_steps: DEFAULT_MAX_AGENT_STEPS,
            tool_limits: ToolLimits::default(),
            retry: RetryPolicy::default(),
            context: ContextBudget::default(),
        };
        let mut toolbox = Toolbox::new(project, self.renderer.clone());
        // 建模规格台账放在本机数据目录，按项目和渲染目标分开（Web 端存在浏览器本地存储）。
        toolbox.set_modeling_store(ModelingStore::new(self.home.join("modeling")));
        toolbox.set_home(self.home.clone());
        Ok(Agent::new(self.client.with_model(model), toolbox, config, thread))
    }

    /// 开新对话。会话文件在第一轮结束时才写，没说过话的对话不留记录。
    /// `render_target` 给了就是这段对话自己的渲染目标（同一个目录里有多个入口文件时用），
    /// 不改项目的默认目标。`model` 不给就用默认模型。
    pub async fn start_thread(
        &self,
        project_root: &Path,
        render_target: Option<&str>,
        model: Option<&str>,
    ) -> Result<ManagedThread, RuntimeError> {
        let mut agent = self.agent(project_root, self.pick(model).await, Thread::new())?;
        let project_root = agent.toolbox.project.root().to_path_buf();
        let mut saved_render_target = None;
        if let Some(target) = render_target {
            agent
                .toolbox
                .project
                .use_render_target(target)
                .map_err(|e| RuntimeError::Project(project_root.display().to_string(), e.to_string()))?;
        } else {
            // 没指定时沿用项目默认值，不用单独记。
            saved_render_target = agent.toolbox.project.render_target().map(str::to_string);
        }
        Ok(ManagedThread { agent, project_root, saved: false, saved_epoch: None, saved_render_target, titled: false })
    }

    /// 恢复对话：`query` 是完整 ID、唯一前缀或 `last`（`project` 下最近的对话）。
    /// `model` 不给就接着用这段对话上次的模型。
    pub async fn resume_thread(
        &self,
        query: &str,
        project: Option<&Path>,
        model: Option<&str>,
    ) -> Result<ManagedThread, RuntimeError> {
        let project = project.map(|p| p.canonicalize().unwrap_or_else(|_| p.to_path_buf()));
        let thread_id = self.store.resolve(query, project.as_deref())?;
        let stored = self.store.load(&thread_id)?;
        let StoredThread { thread_id, project_root, epoch, model: stored_model, render_target, title, turns, .. } = stored;
        // 以前版本记的是 `tier-low` 这样的档位，当作没选过。
        let previous = stored_model.as_deref().filter(|m| !m.starts_with("tier-"));
        let chosen = self.pick(model.or(previous)).await;
        let same_model = stored_model.as_deref() == Some(chosen.id.as_str());
        let thread_epoch = epoch.clone().filter(|_| same_model).unwrap_or_else(new_id);
        let thread = Thread::restore(thread_id, thread_epoch, turns);
        let mut agent = self.agent(&project_root, chosen, thread)?;
        if let Some(target) = &render_target {
            // 记录的路径无效（手改过文件）就用项目默认值。
            let _ = agent.toolbox.project.use_render_target(target);
        }
        let saved_render_target = agent.toolbox.project.render_target().map(str::to_string);
        Ok(ManagedThread { agent, project_root, saved: true, saved_epoch: epoch, saved_render_target, titled: title.is_some() })
    }
}

/// 一段正在使用的对话及其落盘状态。
pub struct ManagedThread {
    pub agent: Agent,
    pub project_root: PathBuf,
    /// 会话文件已经有 `thread` 头。
    saved: bool,
    /// 会话文件里最近的 epoch。
    saved_epoch: Option<String>,
    /// 会话文件里（或项目默认值里）已有的渲染目标。
    saved_render_target: Option<String>,
    /// 有标题了，或者用户自己管，不用再起。
    pub titled: bool,
}

/// 前几轮都没起出标题（比如网关不支持）就算了。
const TITLE_TURNS: usize = 3;
/// 这一轮比起标题还快时，最多等这么久。
const TITLE_WAIT: Duration = Duration::from_secs(5);

impl ManagedThread {
    pub fn id(&self) -> &str {
        &self.agent.thread.id
    }

    /// 跑一轮并写进会话文件。落盘失败不影响这一轮的结果，原因放在返回值的第二项。
    pub async fn run_turn(
        &mut self,
        store: &SessionStore,
        turn_id: String,
        text: &str,
        images: Vec<ReferenceImage>,
        cancel: &CancellationToken,
        emit: &mut (dyn FnMut(Event) + Send),
    ) -> (TurnOutcome, Option<String>) {
        // 标题和这一轮同时进行，一般不会让用户多等。
        let naming = (!self.titled && self.agent.thread.turns.len() < TITLE_TURNS)
            .then(|| tokio::spawn(self.suggest_title(Some(text))));
        let outcome = self.agent.run_turn_with_id(turn_id, text, images, cancel, emit).await;
        let mut warning = self.persist(store, &outcome).err().map(|e| format!("保存会话失败：{e}"));
        if let Some(mut naming) = naming {
            let title = if warning.is_none() && outcome.status == TurnStatus::Completed {
                tokio::select! {
                    title = tokio::time::timeout(TITLE_WAIT, &mut naming) => title.ok().and_then(Result::ok).flatten(),
                    _ = cancel.cancelled() => None,
                }
            } else {
                None
            };
            naming.abort();
            if let Some(crate::title::Suggestion { title, project_name }) = title {
                match self.set_title(store, &title) {
                    Ok(()) => emit(Event::TitleChanged { title, project_name }),
                    Err(error) => warning = Some(format!("保存标题失败：{error}")),
                }
            }
        }
        (outcome, warning)
    }

    /// 让模型按用户说过的话（加上还没进历史的 `next`）起标题。
    pub fn suggest_title(&self, next: Option<&str>) -> impl Future<Output = Option<crate::title::Suggestion>> + Send + use<> {
        let said = self.agent.thread.turns.iter().map(|turn| turn.user_text.as_str()).chain(next);
        let said = said.collect::<Vec<_>>().join("\n\n");
        crate::title::suggest(self.agent.client().clone(), said)
    }

    /// 改标题；至少说过一轮话才有会话文件。
    pub fn set_title(&mut self, store: &SessionStore, title: &str) -> Result<(), SessionError> {
        store.append_title(self.id(), title)?;
        self.titled = true;
        Ok(())
    }

    fn persist(&mut self, store: &SessionStore, outcome: &TurnOutcome) -> Result<(), SessionError> {
        let thread = &self.agent.thread;
        if !self.saved {
            store.create(&thread.id, &self.project_root)?;
            self.saved = true;
        }
        if self.saved_epoch.as_deref() != Some(thread.selection_epoch.as_str()) {
            store.append_epoch(&thread.id, &thread.selection_epoch, &self.agent.model().id)?;
            self.saved_epoch = Some(thread.selection_epoch.clone());
        }
        let target = self.agent.toolbox.project.render_target().map(str::to_string);
        if target != self.saved_render_target
            && let Some(path) = &target
        {
            store.append_render_target(&thread.id, path)?;
            self.saved_render_target = target;
        }
        store.append_turn(&thread.id, &outcome.record)
    }
}
