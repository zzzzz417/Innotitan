//! 出截图、三视图和剖面图。内置引擎的平时就跑；真 OpenSCAD 的默认跳过，本机装了时手动跑：
//!
//! ```sh
//! INNOTITAN_SNAPSHOT_OUT=/tmp/shots cargo test -p innotitan-core --test vision_openscad -- --ignored
//! ```
//!
//! 设了 `INNOTITAN_SNAPSHOT_OUT` 时把 PNG 写到那个目录，方便看图检查视角和剖面。

use std::sync::Arc;

use base64::Engine;
use innotitan_core::project::Project;
use innotitan_core::render::{RenderEngine, Renderer, builtin::BuiltinEngine, openscad::NativeOpenScad};
use innotitan_core::tools::{ToolOutput, Toolbox};
use serde_json::json;

const MODEL: &str = r#"
// 带空腔和侧孔的彩色盒子：剖面能看到壁厚，三视图能看出朝向。
difference() {
    color("SteelBlue") cube([40, 30, 20]);
    translate([3, 3, 3]) cube([34, 24, 20]);
    translate([-1, 15, 10]) rotate([0, 90, 0]) cylinder(d = 8, h = 5, $fn = 32);
}
color("Orange") translate([30, 20, 20]) cylinder(d = 6, h = 10, $fn = 32);
"#;

fn png_of(output: &ToolOutput) -> Vec<u8> {
    assert!(!output.failed, "{}", output.text);
    assert_eq!(output.images.len(), 1, "{}", output.text);
    base64::engine::general_purpose::STANDARD.decode(&output.images[0].data).unwrap()
}

fn save(name: &str, png: &[u8]) -> (u32, u32) {
    let image = image::load_from_memory(png).unwrap();
    if let Some(dir) = std::env::var_os("INNOTITAN_SNAPSHOT_OUT") {
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(std::path::Path::new(&dir).join(format!("{name}.png")), png).unwrap();
    }
    (image.width(), image.height())
}

#[tokio::test]
#[ignore = "需要本机安装 OpenSCAD"]
async fn renders_vision_tools_with_openscad() {
    renders_vision_tools(Arc::new(NativeOpenScad::discover(None).unwrap())).await;
}

#[tokio::test]
async fn renders_vision_tools_with_builtin_engine() {
    renders_vision_tools(Arc::new(BuiltinEngine::default())).await;
}

async fn renders_vision_tools(engine: Arc<dyn RenderEngine>) {
    let dir = tempfile::tempdir().unwrap();
    std::fs::write(dir.path().join("main.scad"), MODEL).unwrap();
    let renderer = Arc::new(Renderer::new(engine));
    let mut toolbox = Toolbox::new(Project::open(dir.path()).unwrap(), renderer);

    let cases = [
        ("screenshot", "get_preview_screenshot", json!({}), (1200, 900)),
        ("screenshot-front", "get_preview_screenshot", json!({"view": "front"}), (1200, 900)),
        ("screenshot-custom", "get_preview_screenshot", json!({"azimuth": 200, "elevation": 20}), (1200, 900)),
        ("ortho", "get_orthographic_views", json!({}), (1200, 900)),
        ("ortho-3", "get_orthographic_views", json!({"views": ["back", "left", "bottom"]}), (1200, 900)),
        ("section-x", "get_section_view", json!({"axis": "x"}), (1200, 900)),
        ("section-z-above", "get_section_view", json!({"axis": "z", "position": 10, "keep": "above", "view": "isometric"}), (1200, 900)),
    ];
    for (file, tool, args, size) in cases {
        let output = toolbox.execute(tool, &args.to_string()).await;
        assert_eq!(save(file, &png_of(&output)), size, "{file}");
        // 项目里也存了一份，再截一次还是同一张。
        let (_, path) = output.text.split_once("Saved to ").unwrap();
        assert_eq!(std::fs::read(dir.path().join(path)).unwrap(), png_of(&output), "{path}");
        assert_eq!(toolbox.execute(tool, &args.to_string()).await.text, output.text);
    }

    // 2D：截图换成俯视、1200×630；三视图拒绝。
    std::fs::write(dir.path().join("main.scad"), "difference() { square([40, 20]); translate([20, 10]) circle(d = 8); }\n")
        .unwrap();
    let output = toolbox.execute("get_preview_screenshot", "{}").await;
    assert_eq!(save("screenshot-2d", &png_of(&output)), (1200, 630));
    let output = toolbox.execute("get_orthographic_views", "{}").await;
    assert!(output.failed, "{}", output.text);

    // 编译错误不出图。
    std::fs::write(dir.path().join("main.scad"), "cube([1,1,1]\n").unwrap();
    let output = toolbox.execute("get_preview_screenshot", "{}").await;
    assert!(output.failed && output.images.is_empty(), "{}", output.text);
}
