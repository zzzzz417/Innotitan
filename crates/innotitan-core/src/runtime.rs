//! 把配置、档位、渲染器和会话存储接到一起：开新对话、恢复对话、每轮结束后落盘。
//! `exec` 和 `app-server` 共用。

use std::path::{Path, PathBuf};
use std::sync::{Arc, RwLock};

use innotitan_protocol::Event;
use tokio_util::sync::CancellationToken;

use crate::agent::{Agent, AgentConfig, RetryPolicy, Thread, TurnOutcome, new_id};
use crate::history::ContextBudget;
use crate::project::Project;
use crate::render::Renderer;
use crate::responses::{ModelError, ResponsesClient};
use crate::session::{SessionError, SessionStore, StoredThread};
use crate::tiers::{self, Tier, TierCatalog};
use crate::modeling::storage::ModelingStore;
use crate::tools::Toolbox;
use crate::tools::reference::ReferenceImage;

#[derive(Debug, thiserror::Error)]
pub enum RuntimeError {
    #[error(
        "后端没有可用的档位：通常是模型渠道没有配置 API Key，或档位没有发布。请在管理后台的模型服务里配置渠道密钥并发布。"
    )]
    NoTiers,
    #[error("没有档位 {0}。可用档位：{1}")]
    UnknownTier(String, String),
    #[error("{0}")]
    Model(#[from] ModelError),
    #[error("{0}")]
    Session(#[from] SessionError),
    #[error("打开项目 {0} 失败：{1}")]
    Project(String, String),
}

pub struct Runtime {
    client: ResponsesClient,
    renderer: Arc<Renderer>,
    store: SessionStore,
    catalog: RwLock<TierCatalog>,
    /// 内核数据目录（`~/.innotitan`）。
    home: PathBuf,
}

impl Runtime {
    /// 取档位列表并检查至少有一个可用档位。
    pub async fn connect(client: ResponsesClient, renderer: Renderer, home: &Path) -> Result<Self, RuntimeError> {
        let catalog = match tiers::fetch_catalog(&client).await {
            Ok(catalog) => catalog,
            // 还没登录时档位接口拒绝访问：先空着启动（桌面端要在内核里登录），开对话前再取。
            Err(error) if client.auth().session().await.is_none() => {
                eprintln!("还没登录，档位列表登录后再取（{error}）");
                tiers::TierCatalog {
                    tiers: Vec::new(),
                    default_tier_code: None,
                    max_agent_steps: tiers::DEFAULT_MAX_AGENT_STEPS,
                    tool_limits: tiers::ToolLimits::default(),
                }
            }
            Err(error) => return Err(error.into()),
        };
        if catalog.tiers.is_empty() && client.auth().session().await.is_some() {
            return Err(RuntimeError::NoTiers);
        }
        Ok(Self {
            client,
            renderer: Arc::new(renderer),
            store: SessionStore::new(home),
            catalog: RwLock::new(catalog),
            home: home.to_path_buf(),
        })
    }

    pub fn client(&self) -> &ResponsesClient {
        &self.client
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

    pub fn catalog(&self) -> TierCatalog {
        self.catalog.read().map(|c| c.clone()).unwrap_or_else(|e| e.into_inner().clone())
    }

    /// 重新从后端取档位列表。
    pub async fn refresh_catalog(&self) -> Result<TierCatalog, RuntimeError> {
        let catalog = tiers::fetch_catalog(&self.client).await?;
        if let Ok(mut slot) = self.catalog.write() {
            *slot = catalog.clone();
        }
        Ok(catalog)
    }

    pub fn resolve_tier(&self, requested: Option<&str>) -> Result<Tier, RuntimeError> {
        let catalog = self.catalog();
        if catalog.tiers.is_empty() {
            return Err(RuntimeError::NoTiers);
        }
        // 直连只有一个档位，settings.json 里留着的后端档位不算错。
        let requested = requested.filter(|_| self.client.direct().is_none());
        catalog.resolve(requested).cloned().ok_or_else(|| {
            let codes: Vec<_> = catalog.tiers.iter().map(|t| t.code.as_str()).collect();
            RuntimeError::UnknownTier(requested.unwrap_or_default().to_string(), codes.join(", "))
        })
    }

    fn agent(&self, project_root: &Path, tier: &Tier, thread: Thread) -> Result<Agent, RuntimeError> {
        let project = Project::open(project_root)
            .map_err(|e| RuntimeError::Project(project_root.display().to_string(), e.to_string()))?;
        let catalog = self.catalog();
        let config = AgentConfig {
            model: tier.model_id(),
            max_steps: catalog.max_agent_steps,
            tool_limits: catalog.tool_limits,
            retry: RetryPolicy::default(),
            context: ContextBudget::default(),
            images: tier.supports_images,
            web_search: tier.supports_web_search,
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
        tier: Option<&str>,
        render_target: Option<&str>,
    ) -> Result<ManagedThread, RuntimeError> {
        let tier = self.resolve_tier(tier)?;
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
    /// 不指定档位时沿用上次的档位；上次的档位已下线就用默认档位。
    pub fn resume_thread(
        &self,
        query: &str,
        project: Option<&Path>,
        tier: Option<&str>,
    ) -> Result<ManagedThread, RuntimeError> {
        let project = project.map(|p| p.canonicalize().unwrap_or_else(|_| p.to_path_buf()));
        let thread_id = self.store.resolve(query, project.as_deref())?;
        let stored = self.store.load(&thread_id)?;
        let tier = match tier {
            Some(requested) => self.resolve_tier(Some(requested))?,
            None => match stored.model.as_deref().and_then(|m| self.catalog().resolve(Some(m)).cloned()) {
                Some(tier) => tier,
                None => self.resolve_tier(None)?,
            },
        };
        let StoredThread { thread_id, project_root, epoch, model, routing_token, render_target, turns, .. } = stored;
        let same_model = model.as_deref() == Some(tier.model_id().as_str());
        let thread_epoch = epoch.clone().filter(|_| same_model).unwrap_or_else(new_id);
        let thread = Thread::restore(thread_id, thread_epoch, turns, routing_token);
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

    /// 换档位；模型变了开新 epoch，下一轮落盘时记下。
    pub fn set_tier(&mut self, tier: Tier) {
        self.agent.set_model(&tier.model_id());
        self.agent.config.images = tier.supports_images;
        self.agent.config.web_search = tier.supports_web_search;
        self.tier = tier;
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
        if outcome.routing_token_changed
            && let Some(token) = &thread.routing_token
        {
            store.append_routing_token(&thread.id, token)?;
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
