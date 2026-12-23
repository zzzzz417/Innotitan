//! 能选哪些模型：从模型服务的 `GET /v1/models` 取，取不到（网关不支持、断网）时用内置的几个。
//! 用户没选时用默认的那个，总排在列表第一个。

use std::sync::RwLock;
use std::time::{Duration, Instant};

use serde_json::Value;

use crate::anthropic::{API_VERSION, Direct};

/// 用户没选时用的模型；服务的列表里没有它时用列表的第一个。
pub const DEFAULT_MODEL: &str = "claude-opus-5-6";

const FETCH_TIMEOUT: Duration = Duration::from_secs(5);
/// 取到的列表用多久再刷新；没取到时过多久再试。
const FRESH: Duration = Duration::from_secs(3600);
const RETRY: Duration = Duration::from_secs(60);
const MAX_PAGES: usize = 10;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ModelInfo {
    /// 请求里的模型 ID。
    pub id: String,
    /// 显示名。
    pub name: String,
    pub images: bool,
    pub adaptive_thinking: bool,
    /// 单次输出上限；不知道时为 None。
    pub max_tokens: Option<u32>,
}

impl ModelInfo {
    /// 只知道 ID 的模型，按什么都支持处理。
    pub fn unknown(id: &str) -> Self {
        Self { id: id.into(), name: id.into(), images: true, adaptive_thinking: true, max_tokens: None }
    }

    /// 列表里的一项。兼容网关往往只给 `id`，没写的能力当作支持。
    fn parse(value: &Value) -> Option<Self> {
        let id = value["id"].as_str().filter(|id| !id.is_empty())?;
        let supported = |path: &str| {
            value.pointer(&format!("/capabilities/{path}/supported")).and_then(Value::as_bool).unwrap_or(true)
        };
        Some(Self {
            id: id.into(),
            name: value["display_name"].as_str().filter(|n| !n.is_empty()).unwrap_or(id).into(),
            images: supported("image_input"),
            adaptive_thinking: supported("thinking/types/adaptive"),
            max_tokens: value["max_tokens"].as_u64().and_then(|n| u32::try_from(n).ok()).filter(|n| *n > 0),
        })
    }
}

fn builtin() -> Vec<ModelInfo> {
    [
        (DEFAULT_MODEL, "Claude Opus 5.6"),
        ("claude-fable-5-2", "Claude Fable 5.2"),
        ("claude-sonnet-5-6", "Claude Sonnet 5.6"),
        ("claude-haiku-5-5", "Claude Haiku 5.5"),
        ("claude-opus-5-5", "Claude Opus 5.5"),
    ]
    .map(|(id, name)| ModelInfo { name: name.into(), ..ModelInfo::unknown(id) })
    .into()
}

/// 默认模型移到最前面。
fn default_first(mut models: Vec<ModelInfo>) -> Vec<ModelInfo> {
    if let Some(at) = models.iter().position(|m| m.id == DEFAULT_MODEL) {
        models[..=at].rotate_right(1);
    }
    models
}

struct Cached {
    models: Vec<ModelInfo>,
    /// 来自模型服务，而不是内置列表。
    fetched: bool,
    refresh_at: Instant,
}

/// 模型列表和它的缓存。
#[derive(Default)]
pub struct ModelCatalog {
    cached: RwLock<Option<Cached>>,
    /// 同时只取一次。
    fetching: tokio::sync::Mutex<()>,
}

impl ModelCatalog {
    fn fresh(&self) -> Option<Vec<ModelInfo>> {
        let cached = self.cached.read().ok()?;
        cached.as_ref().filter(|c| Instant::now() < c.refresh_at).map(|c| c.models.clone())
    }

    /// 当前列表，不为空，第一个是默认模型。
    pub async fn list(&self, http: &reqwest::Client, direct: &Direct) -> Vec<ModelInfo> {
        if let Some(models) = self.fresh() {
            return models;
        }
        let _guard = self.fetching.lock().await;
        if let Some(models) = self.fresh() {
            return models;
        }
        let result = tokio::time::timeout(FETCH_TIMEOUT, fetch(http, direct))
            .await
            .unwrap_or_else(|_| Err("超时".into()))
            .and_then(|models| if models.is_empty() { Err("列表是空的".into()) } else { Ok(models) });
        let previous = self.cached.write().ok().and_then(|mut c| c.take());
        let next = match result {
            Ok(models) => Cached { models: default_first(models), fetched: true, refresh_at: Instant::now() + FRESH },
            Err(reason) => {
                // 取到过就接着用上次的，免得用户选的模型忽然不见。
                let (models, fetched) = match previous.filter(|p| p.fetched) {
                    Some(previous) => (previous.models, true),
                    None => {
                        eprintln!("没取到模型列表（{reason}），先用内置的");
                        (builtin(), false)
                    }
                };
                Cached { models, fetched, refresh_at: Instant::now() + RETRY }
            }
        };
        let models = next.models.clone();
        if let Ok(mut cached) = self.cached.write() {
            *cached = Some(next);
        }
        models
    }

    /// 没取到过列表，正在用内置的。
    pub fn is_builtin(&self) -> bool {
        self.cached.read().is_ok_and(|c| c.as_ref().is_some_and(|c| !c.fetched))
    }

    /// 按 ID 找；列表里没有的也能用（网关可能不列全），能力按都支持算。
    pub fn find(&self, id: &str) -> ModelInfo {
        self.cached
            .read()
            .ok()
            .and_then(|c| c.as_ref().and_then(|c| c.models.iter().find(|m| m.id == id).cloned()))
            .unwrap_or_else(|| ModelInfo::unknown(id))
    }
}

async fn fetch(http: &reqwest::Client, direct: &Direct) -> Result<Vec<ModelInfo>, String> {
    let mut models: Vec<ModelInfo> = Vec::new();
    let mut after: Option<String> = None;
    for _ in 0..MAX_PAGES {
        let mut request = http
            .get(format!("{}/v1/models", direct.base_url))
            .query(&[("limit", "1000")])
            .header("anthropic-version", API_VERSION);
        if let Some(id) = &after {
            request = request.query(&[("after_id", id)]);
        }
        let response = direct.authorize(request).send().await.map_err(|e| e.without_url().to_string())?;
        if !response.status().is_success() {
            return Err(format!("HTTP {}", response.status().as_u16()));
        }
        let body = response.text().await.map_err(|e| e.without_url().to_string())?;
        let page: Value = serde_json::from_str(&body).map_err(|e| e.to_string())?;
        for model in page["data"].as_array().into_iter().flatten().filter_map(ModelInfo::parse) {
            if !models.iter().any(|m| m.id == model.id) {
                models.push(model);
            }
        }
        after = page["last_id"].as_str().filter(|_| page["has_more"] == true).map(str::to_string);
        if after.is_none() {
            break;
        }
    }
    Ok(models)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn capabilities_are_read_and_missing_ones_count_as_supported() {
        let model = ModelInfo::parse(&json!({
            "id": "m", "display_name": "M", "max_tokens": 8000,
            "capabilities": {"image_input": {"supported": false}, "thinking": {"types": {"adaptive": {"supported": false}}}}
        }));
        let expected =
            ModelInfo { id: "m".into(), name: "M".into(), images: false, adaptive_thinking: false, max_tokens: Some(8000) };
        assert_eq!(model, Some(expected));
        assert_eq!(ModelInfo::parse(&json!({"id": "gw", "capabilities": null})), Some(ModelInfo::unknown("gw")));
        assert_eq!(ModelInfo::parse(&json!({"name": "x"})), None);
    }

    #[test]
    fn the_default_model_comes_first() {
        let models = ["a", "b", DEFAULT_MODEL, "c"].map(ModelInfo::unknown).to_vec();
        let ids: Vec<_> = default_first(models).into_iter().map(|m| m.id).collect();
        assert_eq!(ids, [DEFAULT_MODEL, "a", "b", "c"]);
        assert_eq!(default_first(vec![ModelInfo::unknown("a")])[0].id, "a");
        assert_eq!(builtin()[0].id, DEFAULT_MODEL);
    }

    #[tokio::test]
    async fn an_unreachable_service_falls_back_to_the_builtin_list() {
        let settings = crate::anthropic::AnthropicSettings {
            base_url: Some("http://127.0.0.1:1".into()),
            api_key: Some("k".into()),
            ..Default::default()
        };
        let catalog = ModelCatalog::default();
        assert_eq!(catalog.list(&reqwest::Client::new(), &settings.resolve().unwrap()).await, builtin());
        assert_eq!(catalog.find("自定义"), ModelInfo::unknown("自定义"));
    }
}
