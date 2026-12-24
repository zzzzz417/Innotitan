//! 几个零件各切各的格子，再隔开摆进同一个大网格里。
//!
//! 挨着的零件要是共用一套格子，接触面两侧就会共用节点，等于焊在一起。隔开以后求解器照旧，
//! 零件之间只通过连接相互作用。

use crate::Point;
use crate::grid::Grid;
use crate::mesh::Mesh;

/// 几个零件时，多重网格最多变粗几次。摆放的间隔按它留，最粗时也不会碰到一起。
const DEPTH: usize = 6;
/// 大网格最多多少格：每格要占几个字节的查找表。
const MAX_BOX: usize = 40_000_000;

pub struct Islands {
    pub h: f64,
    pub grids: Vec<Grid>,
    /// 每个零件从大网格的哪里开始。
    offsets: Vec<[usize; 3]>,
    pub size: [usize; 3],
    pub depth: usize,
    /// 沿哪个方向排开。
    axis: usize,
}

/// 沿空间最省的方向排开：(每个的起点, 总大小, 方向)。
fn layout(sizes: &[[usize; 3]]) -> (Vec<[usize; 3]>, [usize; 3], usize) {
    let step = 1usize << DEPTH;
    let along = |axis: usize| {
        let mut size = [0, 1, 2].map(|k| sizes.iter().map(|s| s[k]).max().unwrap_or(1));
        let mut offsets = Vec::with_capacity(sizes.len());
        let mut next = 0;
        for part in sizes {
            let mut offset = [0; 3];
            offset[axis] = next;
            offsets.push(offset);
            size[axis] = next + part[axis];
            next += (part[axis].div_ceil(step) + 1) * step;
        }
        (offsets, size, axis)
    };
    [0, 1, 2].map(along).into_iter().min_by_key(|(_, size, _)| size.iter().product::<usize>()).unwrap()
}

/// 边长不小于 `h`、又放得下的格子。
pub fn fitting(meshes: &[&Mesh], mut h: f64) -> f64 {
    let bounds: Vec<(Point, Point)> = meshes.iter().map(|mesh| mesh.bounds()).collect();
    while meshes.len() > 1 {
        let sizes: Vec<[usize; 3]> = bounds.iter().map(|(min, max)| Grid::cells(*min, *max, h)).collect();
        if layout(&sizes).1.iter().product::<usize>() <= MAX_BOX {
            break;
        }
        h *= 1.1;
    }
    h
}

impl Islands {
    pub fn new(meshes: &[&Mesh], h: f64) -> Self {
        let grids: Vec<Grid> = meshes.iter().map(|mesh| Grid::new(mesh, h)).collect();
        let sizes: Vec<[usize; 3]> = grids.iter().map(|grid| grid.size).collect();
        let (offsets, size, axis) = layout(&sizes);
        // 只有一个零件时没有碰到别人的问题，随便变粗。
        let depth = if grids.len() == 1 { usize::MAX } else { DEPTH };
        Self { h, grids, offsets, size, depth, axis }
    }

    /// 零件里的格子或格点在大网格里的位置。
    pub fn place(&self, part: usize, at: [usize; 3]) -> [usize; 3] {
        std::array::from_fn(|k| at[k] + self.offsets[part][k])
    }

    /// 大网格里的格点属于哪个零件。
    pub fn part(&self, at: [usize; 3]) -> usize {
        self.offsets.iter().rposition(|offset| offset[self.axis] <= at[self.axis]).unwrap_or(0)
    }

    /// 大网格里的格点实际在哪。
    pub fn position(&self, at: [usize; 3]) -> Point {
        let part = self.part(at);
        std::array::from_fn(|k| self.grids[part].origin[k] + (at[k] - self.offsets[part][k]) as f64 * self.h)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::mesh::block;

    #[test]
    fn parts_never_share_a_node_even_on_the_coarsest_grid() {
        let meshes = [block([0.0; 3], [200.0, 5.0, 100.0]), block([0.0; 3], [5.0, 130.0, 64.0]), block([7.0; 3], [9.0, 9.0, 9.0])];
        let islands = Islands::new(&meshes.each_ref(), 1.0);
        for (index, grid) in islands.grids.iter().enumerate() {
            let far = islands.place(index, grid.size);
            assert_eq!((islands.part(islands.place(index, [0; 3])), islands.part(far)), (index, index));
            let max = meshes[index].bounds().1;
            assert!((0..3).all(|k| (islands.position(far)[k] - max[k]).abs() < 1e-9));
            if index + 1 < meshes.len() {
                let next = islands.place(index + 1, [0; 3])[islands.axis];
                assert!(far[islands.axis].div_ceil(1 << DEPTH) < next >> DEPTH);
                assert_eq!(next % (1 << DEPTH), 0);
            }
        }
    }
}
