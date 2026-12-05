//! 版本化的建模示例，移植自 `modeling/templates.ts`。
//!
//! 都是自带的原创 OpenSCAD 源码；外部链接只说明参考的做法，不是复制的源码。模板默认值
//! 只是假设，不能当成用户事实。

use serde::Serialize;

use super::{Axis, HoleReference, Metric, Provenance, Relation, Requirement, SourceKind, Specification, Status, Unit};

#[derive(Debug, Clone, Serialize)]
pub struct Parameter {
    pub label: &'static str,
    pub default: f64,
    pub min: f64,
    pub max: f64,
}

#[derive(Debug, Clone, Serialize)]
pub struct Reference {
    pub title: &'static str,
    pub url: &'static str,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Category {
    Electronics,
    Mechanical,
}

pub struct Template {
    pub id: &'static str,
    pub version: &'static str,
    pub title: &'static str,
    pub description: &'static str,
    pub category: Category,
    /// 有序：生成的源码按这个顺序声明参数。
    pub parameters: Vec<(&'static str, Parameter)>,
    pub references: Vec<Reference>,
    pub body: &'static str,
}

fn p(label: &'static str, default: f64, min: f64, max: f64) -> Parameter {
    Parameter { label, default, min, max }
}

pub fn templates() -> Vec<Template> {
    vec![
        Template {
            id: "electronics-enclosure",
            version: "1.1.0",
            title: "板卡外壳与上盖 / PCB enclosure",
            category: Category::Electronics,
            description: "可调板卡包络、四角安装柱、独立上盖；装配与打印布局。尺寸是示例，连接器位置需按真实板卡调整。",
            parameters: vec![
                ("pcb_x", p("板卡长度 / PCB X", 60.0, 20.0, 200.0)),
                ("pcb_y", p("板卡宽度 / PCB Y", 40.0, 20.0, 200.0)),
                ("cavity_z", p("内部高度 / Cavity height", 20.0, 10.0, 100.0)),
                ("wall", p("壁厚 / Wall", 2.0, 1.2, 5.0)),
                ("clearance", p("板卡边缘间隙 / PCB clearance", 1.0, 0.2, 5.0)),
                ("hole_d", p("螺钉通孔 / Screw hole", 3.2, 2.0, 4.0)),
            ],
            references: vec![Reference { title: "BOSL2 attachment design patterns", url: "https://github.com/BelfrySCAD/BOSL2" }],
            body: BODY_0,
        },
        Template {
            id: "mechanical-bracket",
            version: "1.1.0",
            title: "双孔 L 支架 / L bracket",
            category: Category::Mechanical,
            description: "底板与立板一体打印，孔径 / 孔距可调；不包含未经验证的承载声明。",
            parameters: vec![
                ("width", p("宽度 / Width", 50.0, 25.0, 150.0)),
                ("depth", p("底板长度 / Depth", 40.0, 20.0, 150.0)),
                ("height", p("高度 / Height", 35.0, 20.0, 150.0)),
                ("wall", p("厚度 / Thickness", 4.0, 2.0, 10.0)),
                ("hole_d", p("孔径 / Hole diameter", 5.0, 2.0, 12.0)),
            ],
            references: vec![Reference { title: "OpenSCAD examples", url: "https://github.com/openscad/openscad/tree/master/examples" }],
            body: BODY_1,
        },
        Template {
            id: "mechanical-adapter",
            version: "1.1.0",
            title: "四孔转接板 / Adapter plate",
            category: Category::Mechanical,
            description: "中心孔与矩形安装孔阵列；孔距有显式参数与边界断言。",
            parameters: vec![
                ("width", p("宽度 / Width", 60.0, 20.0, 200.0)),
                ("depth", p("长度 / Depth", 50.0, 20.0, 200.0)),
                ("thickness", p("厚度 / Thickness", 4.0, 1.2, 20.0)),
                ("pitch_x", p("X 孔距 / X pitch", 45.0, 10.0, 180.0)),
                ("pitch_y", p("Y 孔距 / Y pitch", 35.0, 10.0, 180.0)),
                ("hole_d", p("安装孔 / Mount hole", 4.0, 2.0, 10.0)),
                ("center_d", p("中心孔 / Center hole", 12.0, 2.0, 50.0)),
            ],
            references: vec![Reference {
                title: "Gridfinity parameter / construction separation",
                url: "https://github.com/kennetek/gridfinity-rebuilt-openscad",
            }],
            body: BODY_2,
        },
    ]
}

pub struct Instance {
    pub template: Template,
    pub parameters: Vec<(&'static str, f64)>,
    pub code: String,
    pub specification: Specification,
}

/// 同 `instantiateModelingTemplate`：参数越界或未知时报错。
pub fn instantiate(id: &str, values: &serde_json::Map<String, serde_json::Value>) -> Result<Instance, String> {
    let template = templates().into_iter().find(|t| t.id == id).ok_or("Unknown template")?;
    if values.keys().any(|key| !template.parameters.iter().any(|(name, _)| name == key)) {
        return Err("Unknown template parameter".into());
    }
    let mut parameters = Vec::new();
    for (name, parameter) in &template.parameters {
        let value = match values.get(*name) {
            None => parameter.default,
            Some(value) => value.as_f64().ok_or_else(|| format!("{name}: expected a number"))?,
        };
        if !value.is_finite() || value < parameter.min || value > parameter.max {
            return Err(format!(
                "{name}: expected {}–{}",
                crate::mesh::js_number(parameter.min),
                crate::mesh::js_number(parameter.max)
            ));
        }
        parameters.push((*name, value));
    }
    let get = |name: &str| parameters.iter().find(|(n, _)| *n == name).map(|(_, v)| *v).unwrap_or_default();
    let mut requirements: Vec<Requirement> = parameters
        .iter()
        .map(|(name, value)| Requirement {
            id: (*name).into(),
            label: template.parameters.iter().find(|(n, _)| n == name).map(|(_, p)| p.label).unwrap_or_default().into(),
            target: Some(*value),
            unit: Unit::Mm,
            tolerance: 0.1,
            relation: Relation::Equal,
            status: Status::Assumption,
            provenance: Provenance { kind: SourceKind::Template, reference: format!("{}@{}", template.id, template.version) },
            user_source: None,
            metric: Metric::Manual,
            feature: None,
            peer_feature: None,
            notes: "模板示例尺寸。请核实实际需求；内部尺寸 / 孔位需要局部量测，不能用整体包围盒替代。".into(),
        })
        .collect();
    let mut bind = |name: &str, metric: Metric, feature: Option<HoleReference>, peer: Option<HoleReference>| {
        if let Some(requirement) = requirements.iter_mut().find(|r| r.id == name) {
            requirement.metric = metric;
            if feature.is_some() {
                requirement.feature = feature;
            }
            if peer.is_some() {
                requirement.peer_feature = peer;
            }
        }
    };
    let hole = |axis: Axis, near: [f64; 3]| Some(HoleReference { axis, near, search_radius: 0.5 });
    match id {
        "mechanical-adapter" => {
            let (width, depth, thickness, pitch_x, pitch_y) =
                (get("width"), get("depth"), get("thickness"), get("pitch_x"), get("pitch_y"));
            let a = hole(Axis::Z, [(width - pitch_x) / 2.0, (depth - pitch_y) / 2.0, thickness / 2.0]);
            bind("width", Metric::SizeX, None, None);
            bind("depth", Metric::SizeY, None, None);
            bind("thickness", Metric::SizeZ, None, None);
            bind("hole_d", Metric::HoleDiameter, a.clone(), None);
            bind("center_d", Metric::HoleDiameter, hole(Axis::Z, [width / 2.0, depth / 2.0, thickness / 2.0]), None);
            bind(
                "pitch_x",
                Metric::HoleDistance,
                a.clone(),
                hole(Axis::Z, [(width + pitch_x) / 2.0, (depth - pitch_y) / 2.0, thickness / 2.0]),
            );
            bind(
                "pitch_y",
                Metric::HoleDistance,
                a,
                hole(Axis::Z, [(width - pitch_x) / 2.0, (depth + pitch_y) / 2.0, thickness / 2.0]),
            );
        }
        "mechanical-bracket" => {
            let (width, depth, wall) = (get("width"), get("depth"), get("wall"));
            bind("width", Metric::SizeX, None, None);
            bind("depth", Metric::SizeY, None, None);
            bind("height", Metric::SizeZ, None, None);
            bind("hole_d", Metric::HoleDiameter, hole(Axis::Z, [width / 4.0, depth * 0.65, wall / 2.0]), None);
        }
        "electronics-enclosure" => {
            let (wall, clearance, hole_d) = (get("wall"), get("clearance"), get("hole_d"));
            let first = wall + clearance + (hole_d + 4.0) / 2.0 + 1.0;
            bind("hole_d", Metric::HoleDiameter, hole(Axis::Z, [first, first, (wall + 5.0) / 2.0]), None);
        }
        _ => {}
    }
    let declarations: Vec<String> = parameters
        .iter()
        .map(|(name, value)| {
            let parameter = &template.parameters.iter().find(|(n, _)| n == name).unwrap().1;
            format!(
                "// {}\n{name} = {}; // [{}:0.1:{}]",
                parameter.label,
                crate::mesh::js_number(*value),
                crate::mesh::js_number(parameter.min),
                crate::mesh::js_number(parameter.max)
            )
        })
        .collect();
    let code = format!(
        "// InnoCAD template: {}@{}\n// Original self-contained OpenSCAD; model units: mm. Confirm all dimensions before fabrication.\n/* [Dimensions / 尺寸] */\n{}\n{}",
        template.id,
        template.version,
        declarations.join("\n"),
        template.body
    );
    let specification = Specification { title: template.title.into(), requirements, measurement_bindings: None };
    Ok(Instance { template, parameters, code, specification })
}

const BODY_0: &str = r#"// @studio {"role":"model_mode"}
model_mode = "parts"; // [assembly, parts]
/* [Hidden] */
$fn=48;
outer_x=pcb_x+2*(clearance+wall);
outer_y=pcb_y+2*(clearance+wall);
base_z=cavity_z+wall;
post_d=hole_d+4;
post_h=5;
inset=post_d/2+1;
assert(pcb_x>2*inset+post_d && pcb_y>2*inset+post_d,"PCB is too small for posts");
assert(cavity_z>post_h+2,"Cavity must clear board and posts");
module screw_positions() {
  for(x=[wall+clearance+inset,wall+clearance+pcb_x-inset])
    for(y=[wall+clearance+inset,wall+clearance+pcb_y-inset]) translate([x,y,0]) children();
}
module base() {
  difference() {
    union() {
      difference() {
        cube([outer_x,outer_y,base_z]);
        translate([wall,wall,wall]) cube([outer_x-2*wall,outer_y-2*wall,cavity_z+0.1]);
      }
      screw_positions() translate([0,0,wall-0.01]) cylinder(d=post_d,h=post_h+0.01);
    }
    screw_positions() translate([0,0,-0.1]) cylinder(d=hole_d,h=wall+post_h+0.2);
  }
}
module lid() {
  difference() {
    cube([outer_x,outer_y,wall]);
    screw_positions() translate([0,0,-0.1]) cylinder(d=hole_d,h=wall+0.2);
  }
}
color("teal") base();
color("teal") translate(model_mode=="assembly"?[0,0,base_z+0.3]:[outer_x+8,0,0]) lid();
// Through-bolt fastening; verify bolt length, nut access and connector cutouts against real hardware.
"#;

const BODY_1: &str = r#"/* [Hidden] */
$fn=48;
assert(width>4*hole_d && depth>wall+2*hole_d && height>wall+2*hole_d,"Holes must have edge clearance");
difference(){
  union(){ cube([width,depth,wall]); cube([width,wall,height]); }
  for(x=[width/4,3*width/4]) {
    translate([x,depth*0.65,-0.1]) cylinder(d=hole_d,h=wall+0.2);
    translate([x,wall+0.1,height*0.65]) rotate([90,0,0]) cylinder(d=hole_d,h=wall+0.2);
  }
}
"#;

const BODY_2: &str = r#"/* [Hidden] */
$fn=64;
assert(pitch_x+hole_d+4<width && pitch_y+hole_d+4<depth,"Mounting holes need edge clearance");
assert(center_d+4<min(pitch_x,pitch_y),"Center hole must not intersect mounting holes");
difference(){
  cube([width,depth,thickness]);
  translate([width/2,depth/2,-0.1]) cylinder(d=center_d,h=thickness+0.2);
  for(x=[-pitch_x/2,pitch_x/2]) for(y=[-pitch_y/2,pitch_y/2])
    translate([width/2+x,depth/2+y,-0.1]) cylinder(d=hole_d,h=thickness+0.2);
}
"#;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn instantiates_templates_with_bounded_parameters() {
        let values = serde_json::json!({"pitch_x": 40}).as_object().unwrap().clone();
        let instance = instantiate("mechanical-adapter", &values).unwrap();
        assert!(instance.code.starts_with("// InnoCAD template: mechanical-adapter@1.1.0\n"));
        assert!(instance.code.contains("// X 孔距 / X pitch\npitch_x = 40; // [10:0.1:180]\n"));
        assert!(instance.code.contains("thickness = 4; // [1.2:0.1:20]"));
        let pitch = instance.specification.requirements.iter().find(|r| r.id == "pitch_x").unwrap();
        assert_eq!(pitch.metric, Metric::HoleDistance);
        assert_eq!(pitch.feature.as_ref().unwrap().near, [10.0, 7.5, 2.0]);
        assert_eq!(pitch.peer_feature.as_ref().unwrap().near, [50.0, 7.5, 2.0]);

        let bad = serde_json::json!({"pitch_x": 1}).as_object().unwrap().clone();
        assert_eq!(instantiate("mechanical-adapter", &bad).err().unwrap(), "pitch_x: expected 10–180");
        let unknown = serde_json::json!({"nope": 1}).as_object().unwrap().clone();
        assert_eq!(instantiate("mechanical-adapter", &unknown).err().unwrap(), "Unknown template parameter");
        assert!(instantiate("nope", &serde_json::Map::new()).is_err());
        for template in templates() {
            let mut instance = instantiate(template.id, &serde_json::Map::new()).unwrap();
            crate::modeling::validate_specification(&mut instance.specification).unwrap();
        }
    }
}
