mod app_server;
mod ask;
mod common;
mod exec;
mod info;
mod printer;
mod sessions;
mod tui;

use std::path::PathBuf;

use clap::{Parser, Subcommand};
use innotitan_core::VERSION;

#[derive(Parser)]
#[command(
    name = "innotitan",
    version = VERSION,
    about = "InnoCAD Agent 内核。不带子命令时进入交互界面",
    args_conflicts_with_subcommands = true
)]
struct Cli {
    #[command(subcommand)]
    command: Option<Command>,
    #[command(flatten)]
    tui: tui::TuiArgs,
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
        /// 接着已有的会话：会话 ID、唯一前缀，或 last（这个项目最近的会话）
        #[arg(long, value_name = "ID")]
        resume: Option<String>,
        /// 用哪个模型（`innotitan models` 列出能选的）；不给时新对话用默认模型，接着的会话用上次的
        #[arg(short = 'm', long, value_name = "ID")]
        model: Option<String>,
        /// 附带参考图（PNG、JPEG、WebP、GIF），可重复，最多 4 张；模型要支持看图
        #[arg(long = "image", value_name = "PATH")]
        images: Vec<PathBuf>,
        /// 以 JSON Lines 输出协议事件
        #[arg(long)]
        json: bool,
    },
    /// 列出能选的模型
    Models,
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
    /// 以 JSON-RPC 2.0（标准输入输出，每行一条）提供服务，供桌面端调用
    AppServer,
    /// 编译渲染项目，输出诊断和几何报告（不调用模型）
    Render {
        #[arg(short = 'C', long, default_value = ".")]
        project: PathBuf,
        #[command(flatten)]
        shot: info::ShotArgs,
    },
    /// 把项目导出成 GLB、3MF、STL 或 OBJ（不调用模型）
    Export {
        #[arg(short = 'C', long, default_value = ".")]
        project: PathBuf,
        /// 写到这个文件，已有的会被替换；OBJ 有颜色时旁边还会写一个同名的 .mtl
        #[arg(short = 'o', long, value_name = "FILE")]
        output: PathBuf,
        /// 文件格式，默认按扩展名
        #[arg(long, value_parser = ["glb", "3mf", "stl", "obj"])]
        format: Option<String>,
    },
    /// 静力仿真：按 <入口名>.sim.json 算强度和变形，出报告和彩图（不调用模型）
    Sim {
        #[arg(short = 'C', long, default_value = ".")]
        project: PathBuf,
    },
    /// 列出仿真能用的材料，包括 ~/.innotitan/materials.json 里自己加的
    Materials,
    /// 显示生效的配置
    Config,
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
    let Some(command) = cli.command else {
        finish(tui::run(cli.tui).await)
    };
    finish(match command {
        Command::Exec { prompt, project, resume, model, images, json } => {
            exec::run(exec::ExecArgs { prompt, project, resume, model, images, json }).await
        }
        Command::Sessions { action: Some(SessionsAction::Show { id }), .. } => sessions::show(id),
        Command::Sessions { action: None, project, all, json } => sessions::list(project, all, json),
        Command::AppServer => app_server::run().await,
        Command::Render { project, shot } => info::render(project, shot).await,
        Command::Export { project, output, format } => info::export(project, output, format).await,
        Command::Sim { project } => info::sim(project).await,
        Command::Materials => info::materials(),
        Command::Models => info::models().await,
        Command::Config => info::show_config(),
    })
}

fn finish(result: anyhow::Result<i32>) -> ! {
    match result {
        Ok(code) => std::process::exit(code),
        Err(error) => {
            eprintln!("错误：{error:#}");
            std::process::exit(1);
        }
    }
}
