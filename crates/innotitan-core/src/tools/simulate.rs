//! 仿真工具：`simulate` 写仿真说明并计算，`list_materials` 列材料库。

use serde_json::{Value, json};

use super::{ToolOutput, Toolbox};
use crate::model::{FunctionTool, ImageData};
use crate::sim;

pub const SIMULATE: &str = "simulate";
pub const MATERIALS: &str = "list_materials";

pub const GUIDANCE: &str = "Strength simulation: use simulate when the user asks whether a part will hold, bend, break or tip over, or asks for a simulation; do not run it unasked. It computes one structural part, or an assembly of up to 8, under gravity, objects resting on it and extra forces. Give each separately made part of an assembly its own entry and state in joints how touching parts are connected: bonded (glued or welded), screw (with the screw positions on the contact surface) or contact (only leaning: presses and rubs, cannot pull). Take the connection from the user or the model; ask when it is unclear, because pairs that touch without a joint count as only leaning. Parts that touch must be within 0.5 mm and must not overlap. Threads, preload, snap-fits, and the strength of the screws and the glue are not computed: report the force on each screw and glued face so the user can choose them. Model each resting object (a laptop, a book) as a module shown with the % modifier, so it is not part of the printed model, and place it exactly where it rests: its faces must touch the part within 0.5 mm. The material of the part, the mass of each object and how the part is held must come from the user or the conversation; if one is missing, ask with ask_user (offer the materials from list_materials by name) instead of assuming it. Never invent material values: choose a material by id, and add an entry under materials only with numbers the user gave, naming where they come from in source. When a force can act in different places or with different strength (a hand anywhere along an edge, 0 to 50 N), give the range with at_to and force_to_n instead of guessing the worst spot. In the report state the verdict per case, the safety factor, the buckling factor, the largest deflection, the weakest place and the assumptions; repeat every warning, call the result a design estimate rather than a safety certification, and say it is uncertain when the tool says so. If a case fails, name the change that would help, and simulate again after changing the model.";

pub fn definitions() -> Vec<FunctionTool> {
    let point = json!({"type": "array", "items": {"type": "number"}, "minItems": 3, "maxItems": 3});
    let side = json!({"type": "string", "enum": ["top", "bottom", "front", "back", "left", "right"]});
    let support = json!({
        "type": "object",
        "properties": {
            "part": {"type": "string", "description": "Assemblies: the structure that is held. Default: the outermost face, or whatever is near the points, of the whole assembly."},
            "face": {"type": "string", "enum": ["top", "bottom", "front", "back", "left", "right"], "description": "The outermost flat face on that side of the part. Give face or points, not both."},
            "points": {"type": "array", "items": point, "description": "Screw positions in model coordinates (needs kind fixed)."},
            "radius_mm": {"type": "number", "description": "Everything within this distance of a point is fixed. Default 4."},
            "kind": {"type": "string", "enum": ["rest", "fixed"], "description": "rest: stands on a surface, can press but not pull (default). fixed: screwed, glued or clamped."}
        },
        "additionalProperties": false
    });
    vec![
        FunctionTool::new(
            SIMULATE,
            "Static strength simulation of one part or an assembly: safety factor, buckling, largest deflection, weakest place, tip-over check, and colored stress and deformation images. Pass spec to save it as <render target>.sim.json and run it; omit spec to run the saved file again, for example after changing the model. Forces can vary in position and size. Takes from a few seconds to a few minutes.",
            json!({
                "type": "object",
                "properties": {
                    "spec": {
                        "type": "object",
                        "description": "What to simulate. Units: mm, N, kg; Z is up, front is -Y.",
                        "properties": {
                            "parts": {
                                "type": "object",
                                "description": "Parts by name: 1 to 8 with role structure, and any number with role load.",
                                "additionalProperties": {
                                    "type": "object",
                                    "properties": {
                                        "module": {"type": "string", "description": "OpenSCAD statement that makes only this part, in its position during use, e.g. \"stand();\""},
                                        "role": {"type": "string", "enum": ["structure", "load"], "description": "structure (default): a part to check. load: only adds its weight."},
                                        "material": {"type": "string", "description": "Material id from list_materials. Required for a structure."},
                                        "mass_kg": {"type": "number", "description": "Required for a load."},
                                        "print_up": {"type": "array", "items": {"type": "number"}, "minItems": 3, "maxItems": 3, "description": "Direction, in use coordinates, that points up while printing. Default [0,0,1]."},
                                        "infill": {"type": "number", "description": "Infill from 0.05 to 1 when the user states one."}
                                    },
                                    "required": ["module"],
                                    "additionalProperties": false
                                }
                            },
                            "joints": {
                                "type": "array",
                                "description": "Assemblies only: how touching structures are connected, one entry per pair. Touching pairs without an entry only lean on each other.",
                                "items": {
                                    "type": "object",
                                    "properties": {
                                        "type": {"type": "string", "enum": ["bonded", "contact", "screw"], "description": "bonded: whole touching face glued or welded. contact: only leaning, can slide and open. screw: held at points, the rest of the face only leans."},
                                        "parts": {"type": "array", "items": {"type": "string"}, "minItems": 2, "maxItems": 2},
                                        "points": {"type": "array", "items": point, "description": "screw only: where each screw crosses the contact face, in model coordinates."},
                                        "diameter_mm": {"type": "number", "description": "screw only: nominal diameter, 4 for M4. Default 4."}
                                    },
                                    "required": ["type", "parts"],
                                    "additionalProperties": false
                                }
                            },
                            "cases": {
                                "type": "array",
                                "description": "1 to 8 load cases.",
                                "items": {
                                    "type": "object",
                                    "properties": {
                                        "name": {"type": "string"},
                                        "support": {"description": "One support or a list of them.", "anyOf": [support, {"type": "array", "items": support}]},
                                        "gravity": {"type": "boolean", "description": "Default true."},
                                        "duration": {"type": "string", "enum": ["long", "short"], "description": "long (default): permanent load, plastics keep only part of their strength. short: brief load such as a push."},
                                        "extra": {
                                            "type": "array",
                                            "description": "Extra forces, e.g. a hand pressing down.",
                                            "items": {
                                                "type": "object",
                                                "properties": {
                                                    "on": {"type": "string", "description": "Part name."},
                                                    "at": {"description": "A side of that part or a point [x,y,z] on it.", "anyOf": [side, point]},
                                                    "force_n": {"type": "array", "items": {"type": "number"}, "minItems": 3, "maxItems": 3, "description": "Force vector in newtons; [0,0,-50] presses down with about 5 kg."},
                                                    "at_to": {"description": "Only when the position varies: the force moves in a straight line from at to here. On a structure both must be points.", "anyOf": [side, point]},
                                                    "force_to_n": {"type": "array", "items": {"type": "number"}, "minItems": 3, "maxItems": 3, "description": "Only when the size varies: the other end of the range. Position and size vary independently; all combinations are checked and the worst is reported."}
                                                },
                                                "required": ["on", "at", "force_n"],
                                                "additionalProperties": false
                                            }
                                        }
                                    },
                                    "required": ["name", "support"],
                                    "additionalProperties": false
                                }
                            },
                            "limits": {
                                "type": "object",
                                "properties": {
                                    "safety_factor": {"type": "number", "description": "Default 2."},
                                    "buckling_factor": {"type": "number", "description": "How many times the load must fit before slender parts buckle. Default 3."},
                                    "max_deflection_mm": {"type": "number"}
                                },
                                "additionalProperties": false
                            },
                            "materials": {
                                "type": "object",
                                "description": "Only for values the user supplied: id to {base, name, density_g_cm3, modulus_mpa, poisson, yield_mpa, layer_strength_mpa, long_term_factor, source}. source is required.",
                                "additionalProperties": {"type": "object"}
                            }
                        },
                        "required": ["parts", "cases"],
                        "additionalProperties": false
                    }
                },
                "additionalProperties": false
            }),
        ),
        FunctionTool::new(
            MATERIALS,
            "List the materials simulate can use, with their values and sources, including the ones the user added.",
            json!({"type": "object", "properties": {}, "additionalProperties": false}),
        ),
    ]
}

impl Toolbox {
    pub(super) fn list_materials(&self) -> Result<ToolOutput, String> {
        let library = sim::materials(self.home.as_deref()).map_err(|e| format!("❌ {e}"))?;
        Ok(ToolOutput::ok(sim::list_materials(&library)))
    }

    pub(super) async fn simulate(&self, args: &Value) -> Result<ToolOutput, String> {
        let Some(target) = self.project.render_target() else {
            return Err("❌ No render target set, so there is nothing to simulate.".into());
        };
        if let Some(value) = args.get("spec").filter(|value| !value.is_null()) {
            // 有的模型会把对象写成字符串。
            let text = value.as_str().map_or_else(|| value.to_string(), str::to_string);
            let spec = sim::Spec::parse(&text).map_err(|e| format!("❌ {e}"))?;
            if let Some((id, _)) = spec.materials.iter().find(|(_, m)| m.source.as_deref().is_none_or(|s| s.trim().is_empty())) {
                return Err(format!("❌ Material {id} has no source. Use values the user supplied and say where they come from, or pick a material from list_materials."));
            }
            let text = serde_json::to_string_pretty(&spec).map_err(|e| format!("❌ {e}"))?;
            self.project.write_file(&sim::spec_path(target), &(text + "\n")).map_err(|e| format!("❌ {e}"))?;
        }
        let report = sim::run(&self.renderer, &self.project, target, self.home.as_deref()).await.map_err(|e| format!("❌ {e}"))?;
        let mut text = report.text;
        if args.get("spec").is_some() {
            text.push_str(&format!("\n仿真说明存在 {}", sim::spec_path(target)));
        }
        Ok(ToolOutput { text, failed: false, images: report.images.iter().map(|png| ImageData::png(png)).collect() })
    }
}
