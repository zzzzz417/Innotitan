//! Agent 内核：模型调用、工具执行、渲染。

pub use innotitan_protocol as protocol;

pub mod agent;
pub mod anthropic;
pub mod auth;
pub mod config;
pub mod edit;
pub mod history;
pub mod login;
pub mod loopback;
pub mod mesh;
pub mod modeling;
pub mod policy;
pub mod render;
pub mod project;
pub mod responses;
pub mod runtime;
pub mod session;
pub mod sse;
pub mod tiers;
pub mod tools;

pub const VERSION: &str = env!("CARGO_PKG_VERSION");
