//! 静力仿真：零件放上重物、受到外力后，变形多少、哪里最弱。
//!
//! 只认网格、材料和工况，不碰磁盘，也不管网格是哪个引擎编译出来的。
//! 单位：毫米、牛、兆帕（N/mm²），Z 朝上。

mod analysis;
#[cfg(test)]
mod assembly_tests;
mod buckling;
mod contact;
mod element;
mod grid;
mod islands;
mod joint;
pub mod material;
mod mesh;
mod solver;
pub mod spec;
mod sweep;

pub use analysis::{Body, Critical, Load, Options, Outcome, PartOutcome, Problem, Stop, Surface};
pub use joint::{JointOutcome, ScrewOutcome};
pub use mesh::Mesh;
pub use sweep::{Moment, Step, Sweep, Worst, describe, sweep};

pub type Point = [f64; 3];

fn sub(a: Point, b: Point) -> Point {
    [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}

fn add(a: Point, b: Point) -> Point {
    [a[0] + b[0], a[1] + b[1], a[2] + b[2]]
}

fn scale(a: Point, by: f64) -> Point {
    a.map(|v| v * by)
}

fn dot(a: Point, b: Point) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

fn cross(a: Point, b: Point) -> Point {
    [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
}

fn length(a: Point) -> f64 {
    dot(a, a).sqrt()
}

fn unit(a: Point) -> Point {
    let size = length(a);
    if size > 0.0 { scale(a, 1.0 / size) } else { a }
}
