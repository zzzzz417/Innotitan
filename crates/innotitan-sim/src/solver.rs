//! 解线性方程组：共轭梯度，用几何多重网格预处理。
//!
//! 刚度矩阵不拼出来，逐格相乘，几十万格也只占几百 MB。

use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, Ordering};

use rayon::prelude::*;

use crate::element::{DOFS, Element, corner, weights};
use crate::grid::NONE;
use crate::{Point, add, dot as along, scale as times, sub};

/// 粗到这么多节点就直接解。
const DIRECT_NODES: usize = 300;
/// 层数很多时，直接解的上限。
const DIRECT_LIMIT: usize = 1200;
/// 一个并行任务至少算这么多格，再小就不值得分给别的线程。
const BLOCK: usize = 512;
const SMOOTHING: usize = 3;
const MAX_ITERATIONS: usize = 2000;

/// 一层网格：有材料的格子和它们的节点。
pub struct Lattice {
    pub size: [usize; 3],
    /// 排序时变化最慢的方向，取最长的，方便并行。
    major: usize,
    /// 每格的位置、八个节点和刚度比例。
    pub positions: Vec<[u32; 3]>,
    pub cells: Vec<[u32; 8]>,
    pub scale: Vec<f64>,
    /// 每格属于第几个零件，也就是用哪个单元。
    pub kind: Vec<u8>,
    /// 节点位置，编号沿 `major` 递增。
    pub nodes: Vec<[u32; 3]>,
    /// 格点 → 节点编号。
    lookup: Vec<u32>,
    blocks: Vec<Block>,
    /// 还能变粗几次。几个零件时再粗下去，隔开的零件会碰到一起。
    depth: usize,
}

/// 一段连续的格子，写到的节点也是连续的一段。隔一块的两块不会写到同一个节点。
struct Block {
    cells: std::ops::Range<usize>,
    nodes: std::ops::Range<usize>,
}

impl Lattice {
    /// `filled` 是每格的位置、刚度比例和零件。
    pub fn new(size: [usize; 3], mut filled: Vec<([u32; 3], f64, u8)>, depth: usize) -> Self {
        let major = (0..3).max_by_key(|&axis| size[axis]).unwrap();
        let order = |p: &[u32; 3]| (p[major], p[(major + 1) % 3], p[(major + 2) % 3]);
        filled.par_sort_unstable_by_key(|(p, ..)| order(p));
        let point = |p: [usize; 3]| p[0] + (size[0] + 1) * (p[1] + (size[1] + 1) * p[2]);
        let at = |p: &[u32; 3], c: usize| -> [usize; 3] {
            let bits = corner(c);
            std::array::from_fn(|axis| p[axis] as usize + bits[axis])
        };
        let mut lookup = vec![NONE; size.iter().map(|n| n + 1).product()];
        let mut nodes: Vec<[u32; 3]> = Vec::new();
        for (p, ..) in &filled {
            for c in 0..8 {
                let position = at(p, c);
                if lookup[point(position)] == NONE {
                    lookup[point(position)] = 0;
                    nodes.push(position.map(|v| v as u32));
                }
            }
        }
        nodes.par_sort_unstable_by_key(order);
        for (index, node) in nodes.iter().enumerate() {
            lookup[point(node.map(|v| v as usize))] = index as u32;
        }
        let cells = filled.iter().map(|(p, ..)| std::array::from_fn(|c| lookup[point(at(p, c))])).collect();

        let wanted = (filled.len() / (rayon::current_num_threads() * 6)).max(BLOCK);
        let mut blocks = Vec::new();
        let mut from = 0;
        while from < filled.len() {
            let mut to = (from + wanted).min(filled.len());
            while to < filled.len() && filled[to].0[major] == filled[to - 1].0[major] {
                to += 1;
            }
            let (low, high) = (filled[from].0[major], filled[to - 1].0[major] + 1);
            let first = nodes.partition_point(|n| n[major] < low);
            let last = nodes.partition_point(|n| n[major] <= high);
            blocks.push(Block { cells: from..to, nodes: first..last });
            from = to;
        }
        let positions = filled.iter().map(|(p, ..)| *p).collect();
        let scale = filled.iter().map(|(_, scale, _)| *scale).collect();
        let kind = filled.iter().map(|(.., kind)| *kind).collect();
        Self { size, major, positions, cells, scale, kind, nodes, lookup, blocks, depth }
    }

    pub fn node_at(&self, p: [usize; 3]) -> u32 {
        if (0..3).any(|axis| p[axis] > self.size[axis]) {
            return NONE;
        }
        self.lookup[p[0] + (self.size[0] + 1) * (p[1] + (self.size[1] + 1) * p[2])]
    }

    fn coarser(&self) -> Self {
        let size = self.size.map(|n| n.div_ceil(2));
        let mut sums = std::collections::HashMap::new();
        for ((p, scale), kind) in self.positions.iter().zip(&self.scale).zip(&self.kind) {
            sums.entry(p.map(|v| v / 2)).or_insert((0.0, *kind)).0 += scale / 8.0;
        }
        let mut filled: Vec<_> = sums.into_iter().map(|(p, (scale, kind))| (p, scale, kind)).collect();
        // HashMap 的顺序每次不同，排好序结果才能重现。
        filled.sort_unstable_by_key(|(p, ..)| *p);
        Self::new(size, filled, self.depth - 1)
    }

    /// 逐块把 `work(格子范围, 这一块的节点起点, 这一块的输出)` 的结果加进 `out`。
    pub fn scatter(&self, out: &mut [f64], work: impl Fn(std::ops::Range<usize>, usize, &mut [f64]) + Sync) {
        debug_assert!(self.major < 3);
        for parity in 0..2 {
            let mut rest = &mut *out;
            let mut taken = 0;
            let mut parts = Vec::with_capacity(self.blocks.len() / 2 + 1);
            for block in self.blocks.iter().skip(parity).step_by(2) {
                let (_, tail) = rest.split_at_mut(block.nodes.start * 3 - taken);
                let (part, tail) = tail.split_at_mut(block.nodes.len() * 3);
                taken = block.nodes.end * 3;
                rest = tail;
                parts.push((block, part));
            }
            let run = |(block, part): (&Block, &mut [f64])| work(block.cells.clone(), block.nodes.start, part);
            // 只有一两块时在本线程做完，不惊动线程池。
            if self.cells.len() <= BLOCK * 2 {
                parts.into_iter().for_each(run);
            } else {
                parts.into_par_iter().for_each(run);
            }
        }
    }

    /// `out = 刚度 * x`，不管约束。
    pub fn multiply(&self, elements: &[Element], stiffness: f64, x: &[f64], out: &mut [f64]) {
        out.par_iter_mut().with_min_len(1 << 16).for_each(|v| *v = 0.0);
        self.scatter(out, |cells, first, out| {
            for cell in cells {
                let nodes = &self.cells[cell];
                let element = &elements[self.kind[cell] as usize];
                let mut force = [0.0; DOFS];
                for (c, &node) in nodes.iter().enumerate() {
                    for axis in 0..3 {
                        let value = x[node as usize * 3 + axis];
                        // 矩阵对称，按列加，编译器能向量化。
                        for (f, k) in force.iter_mut().zip(&element.stiffness[c * 3 + axis]) {
                            *f += k * value;
                        }
                    }
                }
                let scale = self.scale[cell] * stiffness;
                for (c, &node) in nodes.iter().enumerate() {
                    for axis in 0..3 {
                        out[(node as usize - first) * 3 + axis] += force[c * 3 + axis] * scale;
                    }
                }
            }
        });
    }
}

/// 连接的一头：在哪个格子里，和格内坐标。
#[derive(Debug, Clone, Copy)]
pub struct End {
    pub cell: [u32; 3],
    pub local: [f64; 3],
}

impl End {
    fn coarser(&self) -> Self {
        Self { cell: self.cell.map(|v| v / 2), local: std::array::from_fn(|k| (f64::from(self.cell[k] % 2) + self.local[k]) / 2.0) }
    }

    /// 八个节点和各自的权重。
    fn spread(&self, lattice: &Lattice) -> [(u32, f64); 8] {
        let weights = weights(self.local);
        std::array::from_fn(|c| (lattice.node_at(std::array::from_fn(|k| self.cell[k] as usize + corner(c)[k])), weights[c]))
    }
}

/// 两个零件之间的一处连接：垂直方向和沿着面各一根弹簧。
#[derive(Debug, Clone, Copy)]
pub struct Link {
    pub ends: [End; 2],
    pub normal: Point,
    pub press: Spring,
    pub slide: Spring,
}

#[derive(Debug, Clone, Copy)]
pub struct Spring {
    pub value: f64,
    /// 最硬多少：代表一薄层材料。格子变粗时这层也变厚变软，否则粗网格上界面太硬，收敛很慢。
    pub cap: f64,
}

impl Spring {
    fn coarser(self) -> Self {
        Self { cap: self.cap / 2.0, ..self }
    }

    fn strength(self) -> f64 {
        self.value.min(self.cap)
    }
}

/// 查好了节点的连接。
struct Bound {
    ends: [[(u32, f64); 8]; 2],
    normal: Point,
    press: f64,
    slide: f64,
}

impl Bound {
    /// 第一头相对第二头移动了多少。
    fn stretch(&self, x: &[f64]) -> Point {
        let at = |end: &[(u32, f64); 8]| -> Point {
            std::array::from_fn(|axis| end.iter().map(|(node, weight)| x[*node as usize * 3 + axis] * weight).sum())
        };
        sub(at(&self.ends[0]), at(&self.ends[1]))
    }

    fn force(&self, x: &[f64]) -> Point {
        let shift = self.stretch(x);
        let normal = times(self.normal, along(shift, self.normal));
        add(times(normal, self.press), times(sub(shift, normal), self.slide))
    }

    /// 每个自由度的系数：两头符号相反。
    fn entries(&self) -> impl Iterator<Item = (usize, f64)> {
        let [first, second] = &self.ends;
        first.iter().map(|(n, w)| (*n as usize, *w)).chain(second.iter().map(|(n, w)| (*n as usize, -*w))).filter(|(_, w)| *w != 0.0)
    }

    fn hardness(&self, row: usize, column: usize) -> f64 {
        let same = f64::from(u8::from(row == column));
        self.normal[row] * self.normal[column] * (self.press - self.slide) + same * self.slide
    }
}

struct Level {
    links: Vec<Link>,
    bounds: Vec<Bound>,
    lattice: Lattice,
    stiffness: f64,
    fixed: Vec<bool>,
    inverse_diagonal: Vec<f64>,
    largest: f64,
    /// 用过的数组留着再用，不必每次迭代都申请几 MB 内存。
    spare: Mutex<Vec<Vec<f64>>>,
}

pub struct System<'a> {
    elements: &'a [Element],
    levels: Vec<Level>,
    /// 最粗一层的下三角分解，按行存。
    factor: Vec<Vec<f64>>,
}

pub enum Failure {
    Cancelled,
    /// 没有收敛：多半是约束不够，物体能自由移动。
    Unstable,
}

pub fn dot(a: &[f64], b: &[f64]) -> f64 {
    a.par_chunks(4096).zip(b.par_chunks(4096)).map(|(a, b)| a.iter().zip(b).map(|(a, b)| a * b).sum::<f64>()).sum()
}

fn combine(a: &mut [f64], scale: f64, b: &[f64]) {
    a.par_iter_mut().zip(b).with_min_len(4096).for_each(|(a, b)| *a += scale * b);
}

impl Level {
    fn new(elements: &[Element], lattice: Lattice, links: Vec<Link>, stiffness: f64, fixed: Vec<bool>) -> Self {
        let mut diagonal = vec![0.0; fixed.len()];
        for ((nodes, scale), kind) in lattice.cells.iter().zip(&lattice.scale).zip(&lattice.kind) {
            let element = &elements[*kind as usize];
            for (c, &node) in nodes.iter().enumerate() {
                for axis in 0..3 {
                    diagonal[node as usize * 3 + axis] += element.stiffness[c * 3 + axis][c * 3 + axis] * scale * stiffness;
                }
            }
        }
        let bounds: Vec<Bound> = links
            .iter()
            .map(|link| Bound {
                ends: link.ends.map(|end| end.spread(&lattice)),
                normal: link.normal,
                press: link.press.strength(),
                slide: link.slide.strength(),
            })
            .collect();
        for bound in &bounds {
            for (node, weight) in bound.entries() {
                for axis in 0..3 {
                    diagonal[node * 3 + axis] += weight * weight * bound.hardness(axis, axis);
                }
            }
        }
        let inverse_diagonal = diagonal.iter().zip(&fixed).map(|(d, fixed)| if *fixed { 0.0 } else { 1.0 / d }).collect();
        let mut level = Self { links, bounds, lattice, stiffness, fixed, inverse_diagonal, largest: 0.0, spare: Mutex::default() };
        // 幂法估最大特征值，平滑时用。
        let mut x: Vec<f64> = (0..level.fixed.len()).map(|i| ((i * 7919 % 1013) as f64) / 1013.0 - 0.5).collect();
        let mut y = vec![0.0; x.len()];
        for _ in 0..12 {
            let norm = dot(&x, &x).sqrt().max(1e-300);
            x.iter_mut().zip(&level.fixed).for_each(|(v, fixed)| *v = if *fixed { 0.0 } else { *v / norm });
            level.apply(elements, &x, &mut y);
            x.iter_mut().zip(&y).zip(&level.inverse_diagonal).for_each(|((x, y), d)| *x = y * d);
            level.largest = dot(&x, &x).sqrt();
        }
        level.largest *= 1.15;
        level
    }

    /// 一个长度合适的数组，内容是什么不一定。
    fn take(&self) -> Vec<f64> {
        let spare = self.spare.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).pop();
        spare.unwrap_or_else(|| vec![0.0; self.fixed.len()])
    }

    fn give(&self, used: Vec<f64>) {
        self.spare.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).push(used);
    }

    /// 刚度乘 `x`，不管约束。
    fn multiply(&self, elements: &[Element], x: &[f64], out: &mut [f64]) {
        self.lattice.multiply(elements, self.stiffness, x, out);
        // 连接比格子少得多：并行算力，再依次加上去。
        let forces: Vec<Point> = self.bounds.par_iter().with_min_len(512).map(|bound| bound.force(x)).collect();
        for (bound, force) in self.bounds.iter().zip(forces) {
            for (node, weight) in bound.entries() {
                for axis in 0..3 {
                    out[node * 3 + axis] += weight * force[axis];
                }
            }
        }
    }

    fn apply(&self, elements: &[Element], x: &[f64], out: &mut [f64]) {
        self.multiply(elements, x, out);
        out.par_iter_mut().zip(&self.fixed).with_min_len(4096).for_each(|(v, fixed)| {
            if *fixed {
                *v = 0.0;
            }
        });
    }

    /// 切比雪夫平滑：压掉高频误差。前后各做一次相同的，预处理才对称。
    fn smooth(&self, elements: &[Element], right: &[f64], x: &mut [f64], fresh: bool) {
        let (high, low) = (self.largest, self.largest / 12.0);
        let (center, half) = ((high + low) / 2.0, (high - low) / 2.0);
        let (mut residual, mut image, mut direction) = (self.take(), self.take(), self.take());
        residual.copy_from_slice(right);
        if !fresh {
            self.apply(elements, x, &mut image);
            combine(&mut residual, -1.0, &image);
        }
        direction.par_iter_mut().zip(&residual).zip(&self.inverse_diagonal).with_min_len(4096)
            .for_each(|((p, r), d)| *p = r * d / center);
        let mut rho = half / center;
        for step in 0..SMOOTHING {
            combine(x, 1.0, &direction);
            if step + 1 == SMOOTHING {
                break;
            }
            self.apply(elements, &direction, &mut image);
            combine(&mut residual, -1.0, &image);
            let next = 1.0 / (2.0 * center / half - rho);
            let (keep, take) = (next * rho, 2.0 * next / half);
            direction.par_iter_mut().zip(&residual).zip(&self.inverse_diagonal).with_min_len(4096)
                .for_each(|((p, r), d)| *p = keep * *p + take * r * d);
            rho = next;
        }
        [residual, image, direction].into_iter().for_each(|used| self.give(used));
    }
}

/// 细节点由哪些粗节点插值得到：(粗节点位置, 权重)。
fn parents(node: [u32; 3]) -> impl Iterator<Item = ([usize; 3], f64)> {
    let odd = node.map(|v| v % 2 == 1);
    (0..8).filter_map(move |c| {
        let bits = corner(c);
        if (0..3).any(|axis| bits[axis] == 1 && !odd[axis]) {
            return None;
        }
        let weight = 0.5f64.powi(odd.iter().filter(|odd| **odd).count() as i32);
        Some((std::array::from_fn(|axis| node[axis] as usize / 2 + bits[axis]), weight))
    })
}

/// 反过来：粗节点影响哪些细节点。细节点可能不存在。
fn children(node: [u32; 3], size: [usize; 3]) -> impl Iterator<Item = ([usize; 3], f64)> {
    (0..27).filter_map(move |index| {
        let offset = [index % 3 - 1, index / 3 % 3 - 1, index / 9 - 1];
        let child: [i64; 3] = std::array::from_fn(|axis| i64::from(node[axis]) * 2 + offset[axis]);
        let inside = (0..3).all(|axis| child[axis] >= 0 && child[axis] <= size[axis] as i64);
        let weight = 0.5f64.powi(offset.iter().filter(|v| **v != 0).count() as i32);
        inside.then(|| (child.map(|v| v as usize), weight))
    })
}

impl<'a> System<'a> {
    /// `stiffness` 是弹性模量乘格子边长；`fixed` 是每个自由度是否固定。
    pub fn new(elements: &'a [Element], lattice: Lattice, links: Vec<Link>, stiffness: f64, fixed: Vec<bool>) -> Self {
        let mut levels = vec![Level::new(elements, lattice, links, stiffness, fixed)];
        while let Some(fine) = levels.last()
            && fine.lattice.nodes.len() > DIRECT_NODES
            && fine.lattice.depth > 0
        {
            let lattice = fine.lattice.coarser();
            if lattice.nodes.len() * 10 > fine.lattice.nodes.len() * 9 {
                break;
            }
            let mut fixed = vec![false; lattice.nodes.len() * 3];
            for (index, node) in fine.lattice.nodes.iter().enumerate() {
                for (parent, weight) in parents(*node) {
                    let parent = lattice.node_at(parent) as usize;
                    for axis in 0..3 {
                        fixed[parent * 3 + axis] |= weight >= 0.5 && fine.fixed[index * 3 + axis];
                    }
                }
            }
            // 边长加倍，刚度也加倍。
            let stiffness = fine.stiffness * 2.0;
            let coarser = |link: &Link| Link {
                ends: link.ends.map(|end| end.coarser()),
                press: link.press.coarser(),
                slide: link.slide.coarser(),
                ..*link
            };
            let links = fine.links.iter().map(coarser).collect();
            levels.push(Level::new(elements, lattice, links, stiffness, fixed));
        }
        let last = levels.last().unwrap();
        let factor = if last.lattice.nodes.len() <= DIRECT_LIMIT { factorize(elements, last) } else { Vec::new() };
        Self { elements, levels, factor }
    }

    pub fn lattice(&self) -> &Lattice {
        &self.levels[0].lattice
    }

    pub fn fixed(&self) -> &[bool] {
        &self.levels[0].fixed
    }

    /// 刚度乘 `x`，包括固定的自由度上受到的力。
    pub fn react(&self, x: &[f64], out: &mut [f64]) {
        self.levels[0].multiply(self.elements, x, out);
    }

    /// 只算零件本身，不算连接，也不管约束。
    pub fn react_without_links(&self, x: &[f64], out: &mut [f64]) {
        self.levels[0].lattice.multiply(self.elements, self.levels[0].stiffness, x, out);
    }

    /// 每处连接的第一头相对第二头移动了多少。
    pub fn stretches(&self, x: &[f64]) -> Vec<Point> {
        self.levels[0].bounds.par_iter().map(|bound| bound.stretch(x)).collect()
    }

    /// 刚度乘 `x`，固定的自由度是 0。
    pub fn apply(&self, x: &[f64], out: &mut [f64]) {
        self.levels[0].apply(self.elements, x, out);
    }

    /// 大致解一次方程，用来改进别的迭代。
    pub fn improve(&self, right: &[f64]) -> Vec<f64> {
        self.precondition(0, right)
    }

    /// 收回网格，换一组约束再用。
    pub fn into_lattice(mut self) -> Lattice {
        self.levels.swap_remove(0).lattice
    }

    /// 一次 V 形循环。
    fn precondition(&self, depth: usize, right: &[f64]) -> Vec<f64> {
        let level = &self.levels[depth];
        let mut x = level.take();
        x.fill(0.0);
        if depth + 1 == self.levels.len() {
            if self.factor.is_empty() {
                level.smooth(self.elements, right, &mut x, true);
                level.smooth(self.elements, right, &mut x, false);
            } else {
                x.copy_from_slice(right);
                back_substitute(&self.factor, &mut x);
            }
            return x;
        }
        level.smooth(self.elements, right, &mut x, true);
        let mut residual = level.take();
        level.apply(self.elements, &x, &mut residual);
        residual.par_iter_mut().zip(right).with_min_len(4096).for_each(|(r, b)| *r = b - *r);
        let coarse = &self.levels[depth + 1];
        let mut down = coarse.take();
        down.fill(0.0);
        // 和下面插值用的权重一样，只是站在粗节点上收集，才能并行。
        down.par_chunks_mut(3).zip(&coarse.lattice.nodes).with_min_len(256).for_each(|(sum, node)| {
            for (child, weight) in children(*node, level.lattice.size) {
                let child = level.lattice.node_at(child);
                if child != NONE {
                    let from = child as usize * 3;
                    (0..3).for_each(|axis| sum[axis] += weight * residual[from + axis]);
                }
            }
        });
        down.iter_mut().zip(&coarse.fixed).for_each(|(v, fixed)| if *fixed { *v = 0.0 });
        level.give(residual);
        let correction = self.precondition(depth + 1, &down);
        coarse.give(down);
        x.par_chunks_mut(3).zip(&level.lattice.nodes).enumerate().with_min_len(1024).for_each(|(index, (x, node))| {
            for (parent, weight) in parents(*node) {
                let parent = coarse.lattice.node_at(parent) as usize * 3;
                for axis in 0..3 {
                    if !level.fixed[index * 3 + axis] {
                        x[axis] += weight * correction[parent + axis];
                    }
                }
            }
        });
        coarse.give(correction);
        level.smooth(self.elements, right, &mut x, false);
        x
    }

    /// 从 `x` 出发求解，返回迭代次数。
    pub fn solve(&self, force: &[f64], x: &mut [f64], tolerance: f64, cancel: &AtomicBool) -> Result<usize, Failure> {
        let level = &self.levels[0];
        let free = |v: &mut [f64]| v.iter_mut().zip(&level.fixed).for_each(|(v, fixed)| if *fixed { *v = 0.0 });
        let mut target = force.to_vec();
        free(&mut target);
        free(x);
        let goal = dot(&target, &target).sqrt() * tolerance;
        let mut image = vec![0.0; x.len()];
        level.apply(self.elements, x, &mut image);
        let mut residual = target;
        combine(&mut residual, -1.0, &image);
        if dot(&residual, &residual).sqrt() <= goal {
            return Ok(0);
        }
        let mut direction = self.precondition(0, &residual);
        let mut energy = dot(&residual, &direction);
        for iteration in 1..=MAX_ITERATIONS {
            if cancel.load(Ordering::Relaxed) {
                return Err(Failure::Cancelled);
            }
            level.apply(self.elements, &direction, &mut image);
            let step = energy / dot(&direction, &image);
            if !step.is_finite() {
                return Err(Failure::Unstable);
            }
            combine(x, step, &direction);
            combine(&mut residual, -step, &image);
            if dot(&residual, &residual).sqrt() <= goal {
                return Ok(iteration);
            }
            let next = self.precondition(0, &residual);
            let fresh = dot(&residual, &next);
            let keep = fresh / energy;
            energy = fresh;
            direction.par_iter_mut().zip(&next).with_min_len(4096).for_each(|(p, z)| *p = z + keep * *p);
            level.give(next);
        }
        Err(Failure::Unstable)
    }
}

fn factorize(elements: &[Element], level: &Level) -> Vec<Vec<f64>> {
    let size = level.fixed.len();
    let mut rows: Vec<Vec<f64>> = (0..size).map(|row| vec![0.0; row + 1]).collect();
    for ((nodes, scale), kind) in level.lattice.cells.iter().zip(&level.lattice.scale).zip(&level.lattice.kind) {
        let element = &elements[*kind as usize];
        for i in 0..DOFS {
            for j in 0..DOFS {
                let (row, column) = (nodes[i / 3] as usize * 3 + i % 3, nodes[j / 3] as usize * 3 + j % 3);
                if column <= row && !level.fixed[row] && !level.fixed[column] {
                    rows[row][column] += element.stiffness[i][j] * scale * level.stiffness;
                }
            }
        }
    }
    for bound in &level.bounds {
        for (a, first) in bound.entries() {
            for (b, second) in bound.entries().filter(|(b, _)| *b <= a) {
                for i in 0..3 {
                    for j in 0..3 {
                        let (row, column) = (a * 3 + i, b * 3 + j);
                        if column <= row && !level.fixed[row] && !level.fixed[column] {
                            rows[row][column] += first * second * bound.hardness(i, j);
                        }
                    }
                }
            }
        }
    }
    for (index, row) in rows.iter_mut().enumerate() {
        // 固定的自由度留单位对角；其余加一点点，粗网格上松动的碎块才不会除以零。
        row[index] = if level.fixed[index] { 1.0 } else { row[index] * (1.0 + 1e-8) };
    }
    for i in 0..size {
        let (done, rest) = rows.split_at_mut(i);
        let row = &mut rest[0];
        for j in 0..i {
            let sum: f64 = row[..j].iter().zip(&done[j][..j]).map(|(a, b)| a * b).sum();
            row[j] = (row[j] - sum) / done[j][j];
        }
        let sum: f64 = row[..i].iter().map(|v| v * v).sum();
        let original = row[i];
        row[i] = (original - sum).max(original * 1e-10).sqrt();
    }
    rows
}

fn back_substitute(factor: &[Vec<f64>], x: &mut [f64]) {
    for i in 0..x.len() {
        let sum: f64 = factor[i][..i].iter().zip(&x[..i]).map(|(l, x)| l * x).sum();
        x[i] = (x[i] - sum) / factor[i][i];
    }
    for i in (0..x.len()).rev() {
        x[i] /= factor[i][i];
        let value = x[i];
        for (x, l) in x[..i].iter_mut().zip(&factor[i][..i]) {
            *x -= l * value;
        }
    }
}
