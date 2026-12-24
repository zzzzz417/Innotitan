//! Agent 内核：模型调用、工具执行、渲染。

pub use innotitan_protocol as protocol;

pub mod agent;
pub mod anthropic;
pub mod auth;
pub mod config;
pub mod customizer;
pub mod edit;
pub mod export;
pub mod history;
pub mod limits;
pub mod mesh;
pub mod model;
pub mod modeling;
pub mod models;
pub mod policy;
pub mod render;
pub mod project;
pub mod runtime;
pub mod session;
pub mod sim;
pub mod sse;
pub mod title;
pub mod tools;
pub mod wall;

pub const VERSION: &str = match option_env!("INNOTITAN_VERSION") {
    // 发版时由 release.yml 设成 tag 的版本号。
    Some(version) => version,
    None => env!("CARGO_PKG_VERSION"),
};
