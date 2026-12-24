//! 直接编译一个文件，调试用：`cargo run -p innotitan-scad --example scad -- 入口.scad [输出文件]`

use std::path::PathBuf;

use innotitan_scad::{Cache, Cancel, Files, Mode, compile};

struct Folder(PathBuf);

impl Files for Folder {
    fn read(&self, path: &str) -> Option<Vec<u8>> {
        std::fs::read(self.0.join(path)).ok()
    }
}

fn main() {
    let mut args = std::env::args().skip(1);
    let input = PathBuf::from(args.next().expect("缺少入口文件"));
    let output = args.next();
    let folder = Folder(input.parent().map(PathBuf::from).unwrap_or_default());
    let name = input.file_name().and_then(|n| n.to_str()).expect("文件名");
    let two = output.as_deref().is_some_and(|o| o.ends_with(".svg"));
    let mode = if two { Mode::Flat } else { Mode::Solid };
    let result = compile(&folder, name, mode, &Cancel::default(), &Cache::default());
    result.log.iter().for_each(|line| eprintln!("{line}"));
    if let Some(output) = output {
        std::fs::write(output, result.text).expect("写输出文件");
    }
}
