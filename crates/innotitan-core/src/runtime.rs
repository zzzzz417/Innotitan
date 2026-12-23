//! 把配置、档位、渲染器和会话存储接到一起：开新对话、恢复对话、每轮结束后落盘。
//! `exec` 和 `app-server` 共用。

use std::path::{Path, PathBuf};
use std::sync::Arc;

use innotitan_protocol::Event;
use tokio_util::sync::CancellationToken;

use crate::agent::{Agent, AgentConfig, RetryPolicy, Thread, TurnOutcome, new_id};
use crate::history::ContextBudget;
use crate::project::Project;
use crate::render::Renderer;
use crate::anthropic::Direct;
use crate::model::{ModelClient, ModelError};
use crate::session::{SessionError, SessionStore, StoredThread};
use crate::tiers::{DEFAULT_MAX_AGENT_STEPS, Tier, ToolLimits};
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
    renderer: Arc<Renderer>,
    store: SessionStore,
    tier: Tier,
    /// 内核数据目录（`~/.innotitan`）。
    home: PathBuf,
}

impl Runtime {
    pub fn new(direct: Direct, renderer: Renderer, home: &Path) -> Result<Self, RuntimeError> {
        let tier = Tier::new(&direct);
        Ok(Self {
            client: ModelClient::new(direct)?,
            renderer: Arc::new(renderer),
            store: SessionStore::new(home),
            tier,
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

    /// 唯一的档位，来自配置的模型。
    pub fn tier(&self) -> &Tier {
        &self.tier
    }

    fn agent(&self, project_root: &Path, tier: &Tier, thread: Thread) -> Result<Agent, RuntimeError> {
        let project = Project::open(project_root)
            .map_err(|e| RuntimeError::Project(project_root.display().to_string(), e.to_string()))?;
        let config = AgentConfig {
            model: tier.model_id(),
            max_steps: DEFAULT_MAX_AGENT_STEPS,
            tool_limits: ToolLimits::default(),
            retry: RetryPolicy::default(),
            context: ContextBudget::default(),
            images: tier.supports_images,
        };
        let mut toolbox = Toolbox::new(project, self.renderer.clone());
        // 建模规格台账放在本机数据目录，按项目和渲染目标分开（Web 端存在浏览器本地存储）。
        toolbox.set_modeling_store(ModelingStore::new(self.home.join("modeling")));
        Ok(Agent::new(self.client.clone(), toolbox, config, thread))
    }

    /// 开新对话。会话文件在第一轮结束时才写，没说过话的对话不留记录。
    /// `render_target` 给了就是这段对话自己的渲染目标（同一个目录里有多个入口文件时用），
    /// 不改项目的默认目标。
    pub fn start_thread(
        &self,
        project_root: &Path,
        render_target: Option<&str>,
    ) -> Result<ManagedThread, RuntimeError> {
        let tier = self.tier.clone();
        let mut agent = self.agent(project_root, &tier, Thread::new())?;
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
        Ok(ManagedThread { agent, project_root, tier, saved: false, saved_epoch: None, saved_render_target })
    }

    /// 恢复对话：`query` 是完整 ID、唯一前缀或 `last`（`project` 下最近的对话）。
    pub fn resume_thread(
        &self,
        query: &str,
        project: Option<&Path>,
    ) -> Result<ManagedThread, RuntimeError> {
        let project = project.map(|p| p.canonicalize().unwrap_or_else(|_| p.to_path_buf()));
        let thread_id = self.store.resolve(query, project.as_deref())?;
        let stored = self.store.load(&thread_id)?;
        let tier = self.tier.clone();
        let StoredThread { thread_id, project_root, epoch, model, render_target, turns, .. } = stored;
        let same_model = model.as_deref() == Some(tier.model_id().as_str());
        let thread_epoch = epoch.clone().filter(|_| same_model).unwrap_or_else(new_id);
        let thread = Thread::restore(thread_id, thread_epoch, turns);
        let mut agent = self.agent(&project_root, &tier, thread)?;
        if let Some(target) = &render_target {
            // 记录的路径无效（手改过文件）就用项目默认值。
            let _ = agent.toolbox.project.use_render_target(target);
        }
        let saved_render_target = agent.toolbox.project.render_target().map(str::to_string);
        Ok(ManagedThread { agent, project_root, tier, saved: true, saved_epoch: epoch, saved_render_target })
    }
}

/// 一段正在使用的对话及其落盘状态。
pub struct ManagedThread {
    pub agent: Agent,
    pub project_root: PathBuf,
    pub tier: Tier,
    /// 会话文件已经有 `thread` 头。
    saved: bool,
    /// 会话文件里最近的 epoch。
    saved_epoch: Option<String>,
    /// 会话文件里（或项目默认值里）已有的渲染目标。
    saved_render_target: Option<String>,
}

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
        let outcome = self.agent.run_turn_with_id(turn_id, text, images, cancel, emit).await;
        let warning = self.persist(store, &outcome).err().map(|e| format!("保存会话失败：{e}"));
        (outcome, warning)
    }

    fn persist(&mut self, store: &SessionStore, outcome: &TurnOutcome) -> Result<(), SessionError> {
        let thread = &self.agent.thread;
        if !self.saved {
            store.create(&thread.id, &self.project_root)?;
            self.saved = true;
        }
        if self.saved_epoch.as_deref() != Some(thread.selection_epoch.as_str()) {
            store.append_epoch(&thread.id, &thread.selection_epoch, &self.agent.config.model)?;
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
