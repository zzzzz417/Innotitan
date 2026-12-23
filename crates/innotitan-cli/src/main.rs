mod app_server;
mod ask;
mod common;
mod exec;
mod info;
mod login;
mod printer;
mod sessions;

use std::path::PathBuf;

use clap::{Parser, Subcommand};
use innotitan_core::VERSION;

use crate::common::ApiArgs;

#[derive(Parser)]
#[command(name = "innotitan", version = VERSION, about = "InnoCAD Agent 内核")]
struct Cli {
    #[command(subcommand)]
    command: Command,
}

#[derive(Subcommand)]
enum Command {
    /// 在项目目录里执行一轮对话
    Exec {
        /// 要发给模型的话；传 `-` 从标准输入读
        prompt: String,
        /// 项目目录，默认当前目录
        #[arg(short = 'C', long, default_value = ".")]
        project: PathBuf,
        /// 档位代码，如 low、medium、high；默认用后端的默认档位（恢复会话时沿用上次的档位）
        #[arg(long)]
        tier: Option<String>,
        /// 接着已有的会话：会话 ID、唯一前缀，或 last（这个项目最近的会话）
        #[arg(long, value_name = "ID")]
        resume: Option<String>,
        /// 附带参考图（PNG、JPEG、WebP、GIF），可重复，最多 4 张；档位要支持看图
        #[arg(long = "image", value_name = "PATH")]
        images: Vec<PathBuf>,
        /// 以 JSON Lines 输出协议事件
        #[arg(long)]
        json: bool,
        #[command(flatten)]
        api: ApiArgs,
    },
    /// 列出保存的会话，或查看一段会话
    Sessions {
        #[command(subcommand)]
        action: Option<SessionsAction>,
        /// 项目目录，默认当前目录
        #[arg(short = 'C', long, default_value = ".")]
        project: PathBuf,
        /// 列出所有项目的会话
        #[arg(long)]
        all: bool,
        /// 以 JSON 输出
        #[arg(long)]
        json: bool,
    },
    /// 浏览器登录，令牌写入 auth.json
    Login {
        /// 不自动打开浏览器，只打印网址；网址可以在别的机器上打开（如 SSH 登录时）
        #[arg(long)]
        no_browser: bool,
        #[command(flatten)]
        api: ApiArgs,
    },
    /// 退出登录，清除 auth.json 里的令牌
    Logout {
        #[command(flatten)]
        api: ApiArgs,
    },
    /// 以 JSON-RPC 2.0（标准输入输出，每行一条）提供服务，供桌面端调用
    AppServer {
        #[command(flatten)]
        api: ApiArgs,
    },
    /// 列出后端发布的档位
    Tiers {
        #[command(flatten)]
        api: ApiArgs,
    },
    /// 用本机 OpenSCAD 渲染项目，输出诊断和几何报告（不调用模型）
    Render {
        #[arg(short = 'C', long, default_value = ".")]
        project: PathBuf,
    },
    /// 显示生效的配置和凭据来源
    Config {
        #[command(flatten)]
        api: ApiArgs,
    },
}

#[derive(Subcommand)]
enum SessionsAction {
    /// 显示一段会话的内容
    Show {
        /// 会话 ID 或唯一前缀
        id: String,
    },
}

#[tokio::main]
async fn main() {
    let cli = Cli::parse();
    let result = match cli.command {
        Command::Exec { prompt, project, tier, resume, images, json, api } => {
            exec::run(exec::ExecArgs { prompt, project, tier, resume, images, json, api }).await
        }
        Command::Sessions { action: Some(SessionsAction::Show { id }), .. } => sessions::show(id),
        Command::Sessions { action: None, project, all, json } => sessions::list(project, all, json),
        Command::Login { no_browser, api } => login::login(api, no_browser).await,
        Command::Logout { api } => login::logout(api).await,
        Command::AppServer { api } => app_server::run(api).await,
        Command::Tiers { api } => info::list_tiers(api).await,
        Command::Render { project } => info::render(project).await,
        Command::Config { api } => info::show_config(api).await,
    };
    match result {
        Ok(code) => std::process::exit(code),
        Err(error) => {
            eprintln!("错误：{error:#}");
            std::process::exit(1);
        }
    }
}
