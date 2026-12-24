//! 材料库：内置 → 用户 → 项目，后面的覆盖前面的。
//!
//! 填充率和打印方向属于零件，不在这里。

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

const BUILTIN: &str = include_str!("materials.json");

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Material {
    pub name: String,
    pub density_g_cm3: f64,
    pub modulus_mpa: f64,
    pub poisson: f64,
    pub yield_mpa: f64,
    /// 打印件把层拉开的强度；没有就当各方向一样。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub layer_strength_mpa: Option<f64>,
    /// 一直受力时，强度打几折。
    #[serde(default = "one")]
    pub long_term_factor: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_temp_c: Option<f64>,
    // 热仿真用，还没做；没有数据就空着。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub conductivity_w_mk: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub specific_heat_j_kgk: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub expansion_um_mk: Option<f64>,
    pub source: String,
    /// 哪几项没有出处，是估计的。
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub estimated: Vec<String>,
}

fn one() -> f64 {
    1.0
}

/// 用户或项目里写的材料：给了 `base` 就只写要改的几项。
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Custom {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub base: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub density_g_cm3: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub modulus_mpa: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub poisson: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub yield_mpa: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub layer_strength_mpa: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub long_term_factor: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_temp_c: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub conductivity_w_mk: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub specific_heat_j_kgk: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub expansion_um_mk: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source: Option<String>,
}

#[derive(Debug, Clone)]
pub struct Library(BTreeMap<String, Material>);

impl Default for Library {
    fn default() -> Self {
        Self(serde_json::from_str(BUILTIN).expect("内置材料库格式正确"))
    }
}

impl Library {
    pub fn iter(&self) -> impl Iterator<Item = (&str, &Material)> {
        self.0.iter().map(|(id, material)| (id.as_str(), material))
    }

    pub fn get(&self, id: &str) -> Result<&Material, String> {
        self.0.get(id).ok_or_else(|| {
            let known: Vec<&str> = self.0.keys().map(String::as_str).collect();
            format!("没有材料 {id}，可以用：{}", known.join("、"))
        })
    }

    /// 加上一层自定义材料。`base` 可以是下面几层的，也可以是同一层的。
    pub fn extend(&mut self, custom: &BTreeMap<String, Custom>) -> Result<(), String> {
        let mut waiting: Vec<(&String, &Custom)> = custom.iter().collect();
        while !waiting.is_empty() {
            let before = waiting.len();
            let mut left = Vec::new();
            for (id, entry) in std::mem::take(&mut waiting) {
                let depends = entry.base.as_ref().is_some_and(|base| base != id && custom.contains_key(base));
                if depends && !self.0.contains_key(entry.base.as_ref().unwrap()) {
                    left.push((id, entry));
                    continue;
                }
                let material = self.resolve(entry).and_then(check).map_err(|e| format!("材料 {id}：{e}"))?;
                self.0.insert(id.clone(), material);
            }
            if left.len() == before {
                return Err(format!("材料 {} 的 base 互相引用", left[0].0));
            }
            waiting = left;
        }
        Ok(())
    }

    fn resolve(&self, entry: &Custom) -> Result<Material, String> {
        let need = |value: Option<f64>, field: &str| value.ok_or(format!("没有 base 时要写 {field}"));
        let mut material = match &entry.base {
            Some(base) => self.get(base)?.clone(),
            None => Material {
                name: String::new(),
                density_g_cm3: need(entry.density_g_cm3, "density_g_cm3")?,
                modulus_mpa: need(entry.modulus_mpa, "modulus_mpa")?,
                poisson: need(entry.poisson, "poisson")?,
                yield_mpa: need(entry.yield_mpa, "yield_mpa")?,
                layer_strength_mpa: None,
                long_term_factor: 1.0,
                max_temp_c: None,
                conductivity_w_mk: None,
                specific_heat_j_kgk: None,
                expansion_um_mk: None,
                source: String::new(),
                estimated: Vec::new(),
            },
        };
        let mut given = Vec::new();
        let mut set = |field: &'static str, into: &mut f64, value: Option<f64>| {
            if let Some(value) = value {
                *into = value;
                given.push(field);
            }
        };
        set("density_g_cm3", &mut material.density_g_cm3, entry.density_g_cm3);
        set("modulus_mpa", &mut material.modulus_mpa, entry.modulus_mpa);
        set("poisson", &mut material.poisson, entry.poisson);
        set("yield_mpa", &mut material.yield_mpa, entry.yield_mpa);
        set("long_term_factor", &mut material.long_term_factor, entry.long_term_factor);
        material.estimated.retain(|field| !given.contains(&field.as_str()));
        material.layer_strength_mpa = entry.layer_strength_mpa.or(material.layer_strength_mpa);
        material.max_temp_c = entry.max_temp_c.or(material.max_temp_c);
        material.conductivity_w_mk = entry.conductivity_w_mk.or(material.conductivity_w_mk);
        material.specific_heat_j_kgk = entry.specific_heat_j_kgk.or(material.specific_heat_j_kgk);
        material.expansion_um_mk = entry.expansion_um_mk.or(material.expansion_um_mk);
        if let Some(name) = &entry.name {
            material.name = name.clone();
        }
        if !given.is_empty() || entry.layer_strength_mpa.is_some() || material.source.is_empty() {
            let own = entry.source.clone().unwrap_or_else(|| "自定义，没有写出处".into());
            material.source = match &entry.base {
                Some(base) => format!("{own}（其余沿用 {base}）"),
                None => own,
            };
        }
        Ok(material)
    }
}

/// 拦住明显写错单位的数。
fn check(material: Material) -> Result<Material, String> {
    let ranges = [
        ("density_g_cm3", Some(material.density_g_cm3), 0.05, 25.0),
        ("modulus_mpa", Some(material.modulus_mpa), 50.0, 1_200_000.0),
        ("poisson", Some(material.poisson), 0.0, 0.45),
        ("yield_mpa", Some(material.yield_mpa), 0.5, 5000.0),
        ("layer_strength_mpa", material.layer_strength_mpa, 0.5, 5000.0),
        ("long_term_factor", Some(material.long_term_factor), 0.05, 1.0),
    ];
    for (field, value, low, high) in ranges {
        if let Some(value) = value
            && !(low..=high).contains(&value)
        {
            return Err(format!("{field} = {value} 不合理，应在 {low} 到 {high} 之间，检查一下单位"));
        }
    }
    // 屈服应变超过两成的不是硬材料，多半是把 GPa 当成了 MPa。
    if material.yield_mpa > material.modulus_mpa * 0.2 {
        return Err("屈服强度相对弹性模量太大，检查一下单位（两者都用 MPa）".into());
    }
    Ok(material)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn custom(text: &str) -> BTreeMap<String, Custom> {
        serde_json::from_str(text).unwrap()
    }

    #[test]
    fn builtin_materials_are_plausible_and_sourced() {
        for (id, material) in Library::default().iter() {
            check(material.clone()).unwrap_or_else(|e| panic!("{id}: {e}"));
            assert!(!material.source.is_empty() && !material.name.is_empty());
        }
    }

    #[test]
    fn custom_materials_inherit_and_override() {
        let mut library = Library::default();
        library
            .extend(&custom(r#"{"a": {"base": "b", "poisson": 0.3}, "b": {"base": "pla", "yield_mpa": 42, "source": "厂家"}}"#))
            .unwrap();
        let a = library.get("a").unwrap();
        assert_eq!((a.yield_mpa, a.poisson, a.modulus_mpa), (42.0, 0.3, 2300.0));
        assert_eq!(a.estimated, ["long_term_factor"], "自己写了的就不算估计");
        assert_eq!(library.get("b").unwrap().source, "厂家（其余沿用 pla）");
        // 覆盖同名的内置材料。
        library.extend(&custom(r#"{"pla": {"base": "pla", "yield_mpa": 60}}"#)).unwrap();
        assert_eq!(library.get("pla").unwrap().yield_mpa, 60.0);
    }

    #[test]
    fn rejects_mistakes() {
        for (text, reason) in [
            (r#"{"x": {"base": "pla", "modulus_mpa": 2.3}}"#, "单位"),
            (r#"{"x": {"base": "al-6061-t6", "modulus_mpa": 69}}"#, "单位"),
            (r#"{"x": {"base": "wood"}}"#, "没有材料 wood"),
            (r#"{"x": {"yield_mpa": 5}}"#, "density_g_cm3"),
            (r#"{"x": {"base": "y"}, "y": {"base": "x"}}"#, "互相引用"),
        ] {
            let error = Library::default().extend(&custom(text)).unwrap_err();
            assert!(error.contains(reason), "{text}: {error}");
        }
    }
}
