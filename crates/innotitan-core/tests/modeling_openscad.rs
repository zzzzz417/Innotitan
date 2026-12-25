//! 用真的 OpenSCAD 跑一遍多零件检查和规格驱动建模工具。默认跳过；本机装了 OpenSCAD 时手动跑：
//!
//! ```sh
//! cargo test -p innotitan-core --test modeling_openscad -- --ignored --nocapture
//! ```

use std::sync::Arc;

use innotitan_core::modeling::storage::ModelingStore;
use innotitan_core::project::Project;
use innotitan_core::render::{RenderEngine, Renderer, builtin::BuiltinEngine, openscad::NativeOpenScad};
use innotitan_core::tools::{ToolOutput, Toolbox};
use serde_json::{Value, json};

const MODEL: &str = r#"// @studio {"role":"model_mode"}
model_mode = "assembly"; // [assembly, parts]

module base() { cube([60, 40, 5]); }
module rotor() { cylinder(d = 30, h = 8, $fn = 96); }

if (model_mode == "parts") {
    base();
    translate([15, 65, 0]) rotor();
} else {
    base();
    // @studio {"part_id":"rotor","datum":{"origin":[0,0,0],"direction":[0,0,1]}}
    translate([30, 20, 5]) rotor();
}
"#;

fn openscad() -> std::path::PathBuf {
    std::env::var_os("OPENSCAD_BIN").map(Into::into).unwrap_or_else(|| "openscad".into())
}

async fn run(toolbox: &mut Toolbox, name: &str, args: Value) -> Value {
    let ToolOutput { text, failed, .. } = toolbox.execute(name, &args.to_string()).await;
    println!("== {name}\n{text}\n");
    assert!(!failed, "{name} 失败：{text}");
    serde_json::from_str(&text).unwrap_or(Value::String(text))
}

#[tokio::test]
#[ignore = "需要本机 OpenSCAD"]
async fn multipart_and_specification_tools_with_real_openscad() {
    multipart_and_specification_tools(Arc::new(NativeOpenScad::new(openscad()))).await;
}

#[tokio::test]
async fn multipart_and_specification_tools_with_builtin_engine() {
    multipart_and_specification_tools(Arc::new(BuiltinEngine::default())).await;
}

async fn multipart_and_specification_tools(engine: Arc<dyn RenderEngine>) {
    let dir = tempfile::tempdir().unwrap();
    let project = Project::open(dir.path().join("project")).unwrap();
    // 新项目里多零件模型要逐件做，这里测的是改已有的文件。
    project.write_file("main.scad", "cube(1);\n").unwrap();
    let renderer = Arc::new(Renderer::new(engine));
    let mut toolbox = Toolbox::new(project, renderer);
    toolbox.set_modeling_store(ModelingStore::new(dir.path().join("modeling")));
    toolbox.begin_turn("t1");
    toolbox.set_user_request("底座宽 60 mm，转子直径 30±0.05 mm");

    run(&mut toolbox, "get_project_context", json!({})).await;
    run(&mut toolbox, "replace_file", json!({"new_content": MODEL})).await;

    let parts = run(&mut toolbox, "inspect_geometry", json!({"model_mode": "parts"})).await;
    let parts = parts.as_str().unwrap();
    assert!(parts.starts_with("Parts mode (temporary validation render):"), "{parts}");
    assert!(parts.contains("PASS"), "{parts}");
    let assembly = run(&mut toolbox, "inspect_geometry", json!({"model_mode": "assembly"})).await;
    assert!(assembly.as_str().unwrap().contains("60"), "{assembly}");
    // 源码没有被改回去：临时渲染不写文件。
    assert_eq!(toolbox.project.read_file("main.scad").unwrap(), MODEL);

    let listing = run(&mut toolbox, "list_model_parts", json!({"query": "rotor"})).await;
    let fingerprint = listing["sourceFingerprint"].as_str().unwrap().to_string();
    let rotor = listing["parts"]
        .as_array()
        .unwrap()
        .iter()
        .find(|p| p["stablePartId"] == "rotor")
        .unwrap_or_else(|| panic!("没有 rotor：{listing}"));
    let occurrence = rotor["id"].as_str().unwrap().to_string();

    let measured = run(
        &mut toolbox,
        "measure_model_parts",
        json!({
            "source_fingerprint": fingerprint,
            "selections": [{"label": "rotor", "part_ids": [occurrence], "axis": {"origin": [30, 20, 5], "direction": [0, 0, 1]}}]
        }),
    )
    .await;
    let text = measured.to_string();
    assert!(text.contains("radialEnvelopeDiameter"), "{text}");

    let spec = run(&mut toolbox, "get_modeling_spec", json!({})).await;
    let revision = spec["revision"].as_u64().unwrap();
    let requirement = |id: &str, label: &str, metric: &str, reference: &str, target: f64, tolerance: f64| {
        json!({
            "id": id, "label": label, "target": target, "unit": "mm", "tolerance": tolerance, "relation": "equal",
            "status": "confirmed", "provenance": {"kind": "user", "reference": reference}, "metric": metric, "notes": ""
        })
    };
    let saved = run(
        &mut toolbox,
        "set_modeling_spec",
        json!({
            "expected_revision": revision,
            "specification": {"title": "支架", "requirements": [
                requirement("base_w", "底座宽", "size_x", "底座宽 60 mm", 60.0, 0.0),
                // 网格量测有舍入（30.0001）：公差 0 时同 Web 端判为不符，这里用户给了公差。
                requirement("rotor_d", "转子直径", "manual", "转子直径 30±0.05 mm", 30.0, 0.05)
            ]}
        }),
    )
    .await;
    let revision = saved["revision"].as_u64().unwrap_or_else(|| panic!("{saved}"));

    let listing = run(&mut toolbox, "list_model_parts", json!({})).await;
    let fingerprint = listing["sourceFingerprint"].as_str().unwrap().to_string();
    run(
        &mut toolbox,
        "bind_modeling_measurement",
        json!({
            "expected_revision": revision, "source_fingerprint": fingerprint, "requirement_id": "rotor_d",
            "part_ids": ["rotor"], "metric": "radial_diameter", "datum_part_id": "rotor"
        }),
    )
    .await;

    let report = run(&mut toolbox, "validate_modeling_spec", json!({})).await;
    assert_eq!(report["counts"], json!({"pass": 4, "fail": 0, "unknown": 0}), "{report}");
    let html = toolbox.modeling_report_html().unwrap().unwrap();
    assert!(html.contains("<html") && html.contains("rotor_d"));
}
