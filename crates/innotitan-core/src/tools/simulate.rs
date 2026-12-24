//! 仿真工具：`simulate` 写仿真说明并计算，`list_materials` 列材料库。

use serde_json::{Value, json};

use super::{ToolOutput, Toolbox};
use crate::model::{FunctionTool, ImageData};
use crate::sim;

pub const SIMULATE: &str = "simulate";
pub const MATERIALS: &str = "list_materials";

pub const GUIDANCE: &str = "Strength simulation: use simulate when the user asks whether a part will hold, bend, break or tip over, or asks for a simulation; do not run it unasked. It computes one structural part, or an assembly, under gravity, objects resting on it and extra forces. Give each separately made part of an assembly its own entry and state in joints how touching parts are connected: bonded (glued or welded), screw (with the screw positions on the contact surface) or contact (only leaning: presses and rubs, cannot pull). Take the connection from the user or the model; ask when it is unclear, because pairs that touch without a joint count as only leaning. Parts that touch must be within 0.5 mm and must not overlap. Threads, preload, snap-fits, and the strength of the screws and the glue are not computed: report the force on each screw and glued face so the user can choose them. Model each resting object (a laptop, a book) as a module shown with the % modifier, so it is not part of the printed model, and place it exactly where it rests: its faces must touch the part within 0.5 mm. The material of the part, the mass of each object and how the part is held must come from the user or the conversation; if one is missing, ask with ask_user (offer the materials from list_materials by name) instead of assuming it. You may decide on your own to run up to 8 load cases (and up to 8 structural parts) in one call; prefer the few that matter. With more, the program itself shows the user the expected time and computing load and runs only if they agree, so do not ask about that yourself; never split one job into several calls to stay under the limit. Glass, stone and ceramics are brittle: they crack instead of yielding, so tell the user to keep a larger margin. Never invent material values: choose a material by id, and add an entry under materials only with numbers the user gave, naming where they come from in source. When a force can act in different places or with different strength (a hand anywhere along an edge, 0 to 50 N), give the range with at_to and force_to_n instead of guessing the worst spot. In the report state the verdict per case, the safety factor, the buckling factor, the largest deflection, the weakest place and the assumptions; repeat every warning, call the result a design estimate rather than a safety certification, and say it is uncertain when the tool says so. If a case fails, name the change that would help, and simulate again after changing the model.";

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
                                "description": "Parts by name: 1 to 24 with role structure (more than 8 needs the user's consent), and any number with role load.",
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
                                "description": "Load cases, normally 1 to 8. More, up to 64, only runs after the program has asked the user.",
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
                                "description": "Only for values the user supplied: id to {base, name, density_g_cm3, modulus_mpa, poisson, failure_mode (ductile or brittle), yield_mpa (ductile), tensile_strength_mpa, flexural_strength_mpa, compressive_strength_mpa (brittle), layer_strength_mpa, long_term_factor, source}. source is required.",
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

/// 有的模型会把对象写成字符串。
fn spec_text(args: &Value) -> Option<String> {
    let value = args.get("spec").filter(|value| !value.is_null())?;
    Some(value.as_str().map_or_else(|| value.to_string(), str::to_string))
}

impl Toolbox {
    pub(super) fn list_materials(&self) -> Result<ToolOutput, String> {
        let library = sim::materials(self.home.as_deref()).map_err(|e| format!("❌ {e}"))?;
        Ok(ToolOutput::ok(sim::list_materials(&library)))
    }

    /// 要先问过用户才能算的大仿真。参数有错时没有，执行时会说明。
    pub(crate) fn big_simulation(&self, arguments: &str) -> Option<sim::Workload> {
        let args: Value = serde_json::from_str(arguments).unwrap_or_default();
        let workload = match spec_text(&args) {
            Some(text) => sim::Workload::new(&sim::Spec::parse(&text).ok()?),
            None => sim::workload(&self.project, self.project.render_target()?)?,
        };
        workload.needs_consent().then_some(workload)
    }

    /// 用户同意了，下一次大仿真可以算。只管一次。
    pub(crate) fn allow_big_simulation(&mut self) {
        self.simulation_consented = true;
    }

    /// 存下参数里的仿真说明，不计算。
    pub(crate) fn save_simulation(&self, arguments: &str) -> Result<(), String> {
        let args: Value = serde_json::from_str(arguments).unwrap_or_default();
        match (spec_text(&args), self.project.render_target()) {
            (Some(text), Some(target)) => self.save_spec(&text, target),
            _ => Ok(()),
        }
    }

    fn save_spec(&self, text: &str, target: &str) -> Result<(), String> {
        let spec = sim::Spec::parse(text).map_err(|e| format!("❌ {e}"))?;
        if let Some((id, _)) = spec.materials.iter().find(|(_, m)| m.source.as_deref().is_none_or(|s| s.trim().is_empty())) {
            return Err(format!("❌ Material {id} has no source. Use values the user supplied and say where they come from, or pick a material from list_materials."));
        }
        let text = serde_json::to_string_pretty(&spec).map_err(|e| format!("❌ {e}"))?;
        self.project.write_file(&sim::spec_path(target), &(text + "\n")).map_err(|e| format!("❌ {e}"))
    }

    /// `consented`：用户同意过算这么多。
    pub(crate) async fn simulate(&self, args: &Value, consented: bool) -> Result<ToolOutput, String> {
        let Some(target) = self.project.render_target() else {
            return Err("❌ No render target set, so there is nothing to simulate.".into());
        };
        if let Some(text) = spec_text(args) {
            self.save_spec(&text, target)?;
        }
        if !consented && let Some(workload) = sim::workload(&self.project, target).filter(sim::Workload::needs_consent) {
            return Err(format!(
                "❌ Not run: more than {} load cases or structural parts need the user's consent, which was not given ({}). The spec is saved in {}. Reduce it to the ones that matter most, or tell the user they can start it themselves with /sim or `innotitan sim`.",
                sim::FREELY,
                workload.describe(),
                sim::spec_path(target)
            ));
        }
        let report = sim::run(&self.renderer, &self.project, target, self.home.as_deref()).await.map_err(|e| format!("❌ {e}"))?;
        let mut text = report.text;
        if args.get("spec").is_some() {
            text.push_str(&format!("\n仿真说明存在 {}", sim::spec_path(target)));
        }
        Ok(ToolOutput { text, failed: false, images: report.images.iter().map(|png| ImageData::png(png)).collect() })
    }
}
