//! `innotitan exec`：跑一轮对话，可以接着已有的会话。

use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use anyhow::{Context, Result, bail};
use innotitan_core::agent::new_id;
use innotitan_core::history::TurnStatus;
use innotitan_core::tools::reference::ReferenceImage;
use serde_json::json;

use crate::ask::TerminalPrompter;
use crate::common::{ApiArgs, cancel_on_ctrl_c, load_config, runtime};
use crate::printer::Printer;

pub struct ExecArgs {
    pub prompt: String,
    pub project: PathBuf,
    pub tier: Option<String>,
    pub resume: Option<String>,
    pub images: Vec<PathBuf>,
    pub json: bool,
    pub api: ApiArgs,
}

pub async fn run(args: ExecArgs) -> Result<i32> {
    let ExecArgs { prompt, project, tier, resume, images, json, api } = args;
    let images = images.iter().map(|path| read_image(path)).collect::<Result<Vec<_>>>()?;
    // 提示词从标准输入读时，标准输入不能再用来回答提问。
    let interactive = !json && prompt != "-";
    let prompt = if prompt == "-" {
        let mut text = String::new();
        std::io::stdin().read_to_string(&mut text)?;
        text
    } else {
        prompt
    };
    if prompt.trim().is_empty() && images.is_empty() {
        bail!("提示词为空");
    }

    // 恢复会话时，只有命令行明确给的档位才覆盖上次的档位；settings.json 里的默认档位不算。
    let config = load_config(api, tier.clone())?;
    let default_tier = config.tier.clone();
    let runtime = runtime(config).await?;
    let mut thread = match &resume {
        Some(query) => runtime.resume_thread(query, Some(&project), tier.as_deref())?,
        None => runtime.start_thread(&project, default_tier.as_deref(), None)?,
    };

    if let Err(message) = thread.agent.check_images(&images) {
        bail!(message);
    }

    if interactive && let Some(prompter) = TerminalPrompter::detect() {
        thread.agent.set_prompter(Some(Arc::new(prompter)));
    }

    if !runtime.renderer().is_available() {
        eprintln!("警告：找不到 OpenSCAD，编辑会因无法编译检查而被拒绝。可设置 OPENSCAD_BIN。");
    }
    if json {
        let started = json!({
            "method": "thread/started",
            "params": {
                "threadId": thread.id(),
                "projectRoot": thread.project_root,
                "tier": thread.tier.code,
                "resumed": resume.is_some(),
            }
        });
        println!("{started}");
    } else {
        let project = &thread.agent.toolbox.project;
        let resumed = if resume.is_some() {
            format!("，接着会话 {}（已有 {} 轮）", short_id(thread.id()), thread.agent.thread.turns.len())
        } else {
            String::new()
        };
        eprintln!(
            "项目 {}，渲染目标 {}，档位 {}{resumed}",
            project.root().display(),
            project.render_target().unwrap_or("（无）"),
            thread.tier.code
        );
    }

    let cancel = cancel_on_ctrl_c();
    let mut printer = Printer::new(json);
    let (outcome, warning) =
        thread.run_turn(runtime.store(), new_id(), &prompt, images, &cancel, &mut |event| printer.print(event)).await;
    if let Some(warning) = warning {
        eprintln!("警告：{warning}");
    }
    if !json {
        eprintln!(
            "{}",
            printer.dim(&format!("会话 {}，继续对话：innotitan exec --resume {} \"…\"", thread.id(), short_id(thread.id())))
        );
    }
    Ok(if outcome.status == TurnStatus::Completed { 0 } else { 1 })
}

/// 读一张参考图；格式按扩展名。
fn read_image(path: &Path) -> Result<ReferenceImage> {
    let extension = path.extension().and_then(|e| e.to_str()).unwrap_or_default().to_ascii_lowercase();
    let media_type = match extension.as_str() {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "webp" => "image/webp",
        "gif" => "image/gif",
        _ => bail!("参考图 {} 的格式不支持（只支持 PNG、JPEG、WebP、GIF）", path.display()),
    };
    let bytes = std::fs::read(path).with_context(|| format!("读取参考图 {} 失败", path.display()))?;
    let filename = path.file_name().and_then(|n| n.to_str()).unwrap_or("image");
    ReferenceImage::from_bytes(filename, media_type, &bytes, None, None).map_err(anyhow::Error::msg)
}

/// 列表和提示里用的短 ID（前 8 位，`--resume` 接受唯一前缀）。
pub fn short_id(id: &str) -> &str {
    id.get(..8).unwrap_or(id)
}
