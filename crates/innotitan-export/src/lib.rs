//! 把带颜色的三角网格写成常见的模型文件：GLB、3MF、STL、OBJ。
//!
//! 只负责“网格 → 文件内容”，不碰磁盘，也不管网格是哪个引擎编译出来的。

mod glb;
mod obj;
mod stl;
mod three_mf;

pub type Rgba = [u8; 4];
type Point = [f64; 3];

/// 要导出的网格：单位毫米，Z 朝上，从外面看三角形是逆时针。
#[derive(Debug, Clone, Copy)]
pub struct Mesh<'a> {
    /// 每个顶点三个坐标。
    pub positions: &'a [f64],
    /// 每个三角形三个顶点序号。
    pub triangles: &'a [usize],
    /// 每个三角形的颜色，没有指定时为 None。
    pub colors: &'a [Option<Rgba>],
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Format {
    Glb,
    ThreeMf,
    Stl,
    Obj,
}

impl Format {
    pub const ALL: [Self; 4] = [Self::Glb, Self::ThreeMf, Self::Stl, Self::Obj];

    /// 扩展名，不带点。
    pub fn extension(self) -> &'static str {
        match self {
            Self::Glb => "glb",
            Self::ThreeMf => "3mf",
            Self::Stl => "stl",
            Self::Obj => "obj",
        }
    }

    /// 按扩展名认格式，不分大小写。
    pub fn parse(extension: &str) -> Option<Self> {
        Self::ALL.into_iter().find(|format| format.extension().eq_ignore_ascii_case(extension))
    }

    /// 导出时可能写出的所有文件的扩展名，第一个是主文件。
    pub fn extensions(self) -> &'static [&'static str] {
        match self {
            Self::Glb => &["glb"],
            Self::ThreeMf => &["3mf"],
            Self::Stl => &["stl"],
            Self::Obj => &["obj", "mtl"],
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct File {
    pub name: String,
    pub bytes: Vec<u8>,
}

#[derive(Debug, thiserror::Error, PartialEq, Eq)]
pub enum ExportError {
    #[error("模型是空的，没有可导出的面")]
    Empty,
    #[error("网格数据不完整")]
    Invalid,
    #[error("模型太大，超出了 {0} 格式的上限")]
    TooLarge(&'static str),
}

/// 写成 `format` 格式。`name` 是不带扩展名的文件名；第一个文件是主文件，OBJ 有颜色时另有一个 `.mtl`。
pub fn export(mesh: &Mesh, format: Format, name: &str) -> Result<Vec<File>, ExportError> {
    let count = mesh.positions.len() / 3;
    if !mesh.positions.len().is_multiple_of(3)
        || mesh.triangles.len() != mesh.colors.len() * 3
        || mesh.triangles.iter().any(|&index| index >= count)
        || mesh.positions.iter().any(|value| !value.is_finite())
    {
        return Err(ExportError::Invalid);
    }
    let groups = group(mesh);
    if groups.is_empty() {
        return Err(ExportError::Empty);
    }
    let file = |bytes| File { name: format!("{name}.{}", format.extension()), bytes };
    Ok(match format {
        Format::Glb => vec![file(glb::write(mesh, &groups, name)?)],
        Format::ThreeMf => vec![file(three_mf::write(mesh, &groups, name)?)],
        Format::Stl => vec![file(stl::write(mesh, &groups)?)],
        Format::Obj => {
            let (model, materials) = obj::write(mesh, &groups, name);
            let mut files = vec![file(model.into_bytes())];
            files.extend(materials.map(|text| File { name: format!("{name}.mtl"), bytes: text.into_bytes() }));
            files
        }
    })
}

/// 颜色相同的三角形。
struct Group {
    color: Option<Rgba>,
    triangles: Vec<[usize; 3]>,
}

/// 按颜色分组，顺序是颜色第一次出现的顺序。两个角是同一个顶点的三角形没有意义，去掉。
fn group(mesh: &Mesh) -> Vec<Group> {
    let mut groups: Vec<Group> = Vec::new();
    let mut slots = std::collections::HashMap::new();
    for (triangle, &color) in mesh.triangles.as_chunks::<3>().0.iter().zip(mesh.colors) {
        let &[a, b, c] = triangle;
        if a == b || b == c || c == a {
            continue;
        }
        let slot = *slots.entry(color).or_insert_with(|| {
            groups.push(Group { color, triangles: Vec::new() });
            groups.len() - 1
        });
        groups[slot].triangles.push(*triangle);
    }
    groups
}

impl Mesh<'_> {
    fn point(&self, index: usize) -> Point {
        [self.positions[index * 3], self.positions[index * 3 + 1], self.positions[index * 3 + 2]]
    }

    /// 三角形的单位法线；面积为零时没有。
    fn normal(&self, triangle: &[usize; 3]) -> Option<Point> {
        let [a, b, c] = triangle.map(|index| self.point(index));
        unit(cross(sub(b, a), sub(c, a)))
    }
}

fn sub(a: Point, b: Point) -> Point {
    [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}

fn dot(a: Point, b: Point) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

fn cross(a: Point, b: Point) -> Point {
    [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
}

fn unit(v: Point) -> Option<Point> {
    let length = dot(v, v).sqrt();
    (length > 0.0 && length.is_finite()).then(|| v.map(|value| value / length))
}
