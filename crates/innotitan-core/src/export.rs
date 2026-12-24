//! 把项目编译成网格，导出成 GLB、3MF、STL、OBJ 并存盘。

use std::path::{Path, PathBuf};
use std::sync::Mutex;

pub use innotitan_export::{ExportError, Format};
use innotitan_export::{File, Mesh, export};
use innotitan_render::off;

use crate::render::{RenderInput, Renderer, View, format_diagnostics};

/// 编译好、可以导出的模型。
pub struct Model {
    mesh: off::Mesh,
    /// 编译时的警告等，没有时为空。
    pub diagnostics: String,
}

impl Model {
    /// 编译 `input`。编译出错、是 2D 图形或者没有几何时，返回给用户看的说明。
    pub async fn compile(renderer: &Renderer, input: &RenderInput<'_>) -> Result<Self, String> {
        let result = renderer.check(input).await.map_err(|e| e.to_string())?;
        let diagnostics = format_diagnostics(&result.diagnostics);
        if result.errors().next().is_some() {
            return Err(format!("编译不过，没有导出：\n{diagnostics}"));
        }
        if result.view == View::TwoD {
            return Err("这是 2D 图形，只能导出 3D 模型；可以先用 linear_extrude 拉伸".into());
        }
        if result.output.trim().is_empty() {
            return Err(ExportError::Empty.to_string());
        }
        let mesh = tokio::task::spawn_blocking(move || off::parse_off(&result.output));
        Ok(Self { mesh: mesh.await.map_err(|e| e.to_string())??, diagnostics })
    }

    /// 存成 `path`，已有的文件会被替换。返回写出的文件，第一个是 `path`，OBJ 有颜色时旁边还有一个 `.mtl`。
    pub fn save(&self, path: &Path, format: Format) -> Result<Vec<PathBuf>, String> {
        let name = path.file_stem().and_then(|name| name.to_str()).ok_or("文件名无效")?;
        let mut files = self.files(format, name)?;
        // 主文件的扩展名照用户写的来，可能是大写，也可能和格式不同。
        files[0].name = path.file_name().and_then(|name| name.to_str()).ok_or("文件名无效")?.to_string();
        write(path.parent().unwrap_or(Path::new("")), files)
    }

    /// 存到 `dir` 里，名字是 `stem`；重名就加序号（`stem-2`），不动已有的文件。
    pub fn save_new(&self, dir: &Path, stem: &str, format: Format) -> Result<Vec<PathBuf>, String> {
        // 几个导出同时进行时一个一个存，名字才不会撞上。
        static SAVING: Mutex<()> = Mutex::new(());
        let _saving = SAVING.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        let taken = |name: &str| format.extensions().iter().any(|ext| dir.join(format!("{name}.{ext}")).exists());
        let mut name = stem.to_string();
        let mut number = 1;
        while taken(&name) {
            number += 1;
            name = format!("{stem}-{number}");
        }
        write(dir, self.files(format, &name)?)
    }

    fn files(&self, format: Format, name: &str) -> Result<Vec<File>, String> {
        let off::Mesh { positions, triangles, colors } = &self.mesh;
        export(&Mesh { positions, triangles, colors }, format, name).map_err(|e| e.to_string())
    }
}

/// 先都写成临时文件再改名，中途失败不会留下半个文件。
fn write(dir: &Path, files: Vec<File>) -> Result<Vec<PathBuf>, String> {
    let temporary = |file: &File| dir.join(format!(".{}.innotitan-tmp", file.name));
    let written = files.iter().try_for_each(|file| {
        std::fs::write(temporary(file), &file.bytes).map_err(|e| format!("写入 {} 失败：{e}", dir.join(&file.name).display()))
    });
    let renamed = written.and_then(|()| {
        // 主文件最后出现：看到它时，它引用的文件已经在了。
        files.iter().rev().try_for_each(|file| {
            let path = dir.join(&file.name);
            std::fs::rename(temporary(file), &path).map_err(|e| format!("写入 {} 失败：{e}", path.display()))
        })
    });
    if let Err(error) = renamed {
        for file in &files {
            let _ = std::fs::remove_file(temporary(file));
        }
        return Err(error);
    }
    Ok(files.iter().map(|file| dir.join(&file.name)).collect())
}

#[cfg(test)]
mod tests {
    use std::collections::HashMap;

    use super::*;
    use crate::config::Engine;
    use crate::project::Project;

    async fn compile(project: &Project) -> Result<Model, String> {
        let overrides = HashMap::new();
        let input = RenderInput { project, target: "main.scad", overrides: &overrides };
        Model::compile(&Renderer::system(Engine::Builtin, None), &input).await
    }

    fn names(root: &Path) -> Vec<String> {
        let mut names: Vec<_> =
            std::fs::read_dir(root).unwrap().map(|entry| entry.unwrap().file_name().into_string().unwrap()).collect();
        names.retain(|name| name != ".innotitan");
        names.sort();
        names
    }

    #[tokio::test]
    async fn saves_without_touching_existing_files() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let project = Project::open(root).unwrap();
        project.write_file("main.scad", "color(\"red\") cube(10);").unwrap();
        // 只有材质文件重名也要换名字。
        std::fs::write(root.join("box.mtl"), "别人的").unwrap();
        let model = compile(&project).await.unwrap();
        assert_eq!(model.save_new(root, "box", Format::Obj).unwrap(), [root.join("box-2.obj"), root.join("box-2.mtl")]);
        assert_eq!(model.save_new(root, "box", Format::Glb).unwrap(), [root.join("box.glb")]);
        assert_eq!(model.save_new(root, "box", Format::Glb).unwrap(), [root.join("box-2.glb")]);
        assert_eq!(std::fs::read_to_string(root.join("box.mtl")).unwrap(), "别人的");
        assert!(std::fs::read_to_string(root.join("box-2.obj")).unwrap().contains("mtllib box-2.mtl"));

        // 指定了路径就替换。
        std::fs::write(root.join("OUT.STL"), "旧的").unwrap();
        assert_eq!(model.save(&root.join("OUT.STL"), Format::Stl).unwrap(), [root.join("OUT.STL")]);
        assert_eq!(std::fs::metadata(root.join("OUT.STL")).unwrap().len(), 84 + 12 * 50);
        let error = model.save(&root.join("没有/a.stl"), Format::Stl).unwrap_err();
        assert!(error.contains("失败"), "{error}");
        assert_eq!(
            names(root),
            ["OUT.STL", "box-2.glb", "box-2.mtl", "box-2.obj", "box.glb", "box.mtl", "main.scad"],
            "没有留下临时文件"
        );
    }

    #[tokio::test]
    async fn explains_what_cannot_be_exported() {
        let dir = tempfile::tempdir().unwrap();
        let project = Project::open(dir.path()).unwrap();
        for (source, reason) in [("cube(;", "编译不过"), ("square(5);", "2D 图形"), ("x = 1;", "")] {
            project.write_file("main.scad", source).unwrap();
            let error = compile(&project).await.err().unwrap_or_else(|| panic!("{source} 不该能导出"));
            assert!(error.contains(reason), "{source}: {error}");
            println!("{source} → {error}");
        }
    }
}
