//! 立方体单元：八个角点，加上三个二次的内部位移模式（非协调元）。
//!
//! 普通的八节点单元受弯时偏硬，薄板要切很多层才准；加上内部模式后，一两层就能算对弯曲。
//! 所有单元形状相同，所以刚度矩阵只算一次：边长 `h`、弹性模量 `e` 时是 `e * h * stiffness`。

pub const DOFS: usize = 24;
/// 应力分量的顺序：xx yy zz xy yz zx。
pub type Tensor = [f64; 6];

pub struct Element {
    pub stiffness: [[f64; DOFS]; DOFS],
    /// 每个角点的应力：`e / h * corner_stress[corner] * 位移`。
    pub corner_stress: [[[f64; DOFS]; 6]; 8],
}

/// 角点 `c` 的坐标：第 0、1、2 位分别是 x、y、z。
pub fn corner(c: usize) -> [usize; 3] {
    [c & 1, c >> 1 & 1, c >> 2 & 1]
}

/// 局部坐标（0 到 1）处八个角点的形函数。
pub fn weights(local: [f64; 3]) -> [f64; 8] {
    std::array::from_fn(|c| {
        let bits = corner(c);
        (0..3).map(|axis| if bits[axis] == 1 { local[axis] } else { 1.0 - local[axis] }).product()
    })
}

/// 位移梯度 → 应变，写进 `strain` 的第 `column` 列。
fn strain_column<const N: usize>(strain: &mut [[f64; N]; 6], column: usize, axis: usize, gradient: [f64; 3]) {
    strain[axis][column] = gradient[axis];
    // 剪应变 xy、yz、zx。
    for (row, [a, b]) in [(3, [0, 1]), (4, [1, 2]), (5, [2, 0])] {
        if axis == a {
            strain[row][column] = gradient[b];
        } else if axis == b {
            strain[row][column] = gradient[a];
        }
    }
}

/// `local` 处的应变矩阵：角点位移的和内部模式的。
fn strains(local: [f64; 3]) -> ([[f64; DOFS]; 6], [[f64; 9]; 6]) {
    let mut nodal = [[0.0; DOFS]; 6];
    for c in 0..8 {
        let bits = corner(c);
        let gradient = std::array::from_fn(|axis| {
            (0..3)
                .map(|other| match (other == axis, bits[other] == 1) {
                    (true, true) => 1.0,
                    (true, false) => -1.0,
                    (false, true) => local[other],
                    (false, false) => 1.0 - local[other],
                })
                .product()
        });
        for axis in 0..3 {
            strain_column(&mut nodal, c * 3 + axis, axis, gradient);
        }
    }
    let mut inner = [[0.0; 9]; 6];
    for mode in 0..3 {
        // 模式是 1 - ξ²，ξ = 2 * local - 1。
        let mut gradient = [0.0; 3];
        gradient[mode] = -4.0 * (2.0 * local[mode] - 1.0);
        for axis in 0..3 {
            strain_column(&mut inner, mode * 3 + axis, axis, gradient);
        }
    }
    (nodal, inner)
}

fn elastic(poisson: f64) -> [[f64; 6]; 6] {
    let scale = 1.0 / ((1.0 + poisson) * (1.0 - 2.0 * poisson));
    std::array::from_fn(|row| {
        std::array::from_fn(|column| match (row < 3, column < 3) {
            (true, true) if row == column => scale * (1.0 - poisson),
            (true, true) => scale * poisson,
            (false, false) if row == column => 0.5 / (1.0 + poisson),
            _ => 0.0,
        })
    })
}

fn times<const A: usize, const B: usize, const C: usize>(a: &[[f64; B]; A], b: &[[f64; C]; B]) -> [[f64; C]; A] {
    std::array::from_fn(|i| std::array::from_fn(|j| (0..B).map(|k| a[i][k] * b[k][j]).sum()))
}

fn transposed<const A: usize, const B: usize>(a: &[[f64; B]; A]) -> [[f64; A]; B] {
    std::array::from_fn(|i| std::array::from_fn(|j| a[j][i]))
}

fn add<const A: usize, const B: usize>(into: &mut [[f64; B]; A], from: &[[f64; B]; A], scale: f64) {
    for (row, other) in into.iter_mut().zip(from) {
        for (value, other) in row.iter_mut().zip(other) {
            *value += other * scale;
        }
    }
}

impl Element {
    pub fn new(poisson: f64) -> Self {
        let elastic = elastic(poisson);
        let gauss = 0.5 / 3f64.sqrt();
        let mut stiffness = [[0.0; DOFS]; DOFS];
        let mut coupling = [[0.0; DOFS]; 9];
        let mut inner_stiffness = [[0.0; 9]; 9];
        for point in 0..8 {
            let local = corner(point).map(|bit| if bit == 1 { 0.5 + gauss } else { 0.5 - gauss });
            let (nodal, inner) = strains(local);
            let (nodal_stress, inner_stress) = (times(&elastic, &nodal), times(&elastic, &inner));
            add(&mut stiffness, &times(&transposed(&nodal), &nodal_stress), 0.125);
            add(&mut coupling, &times(&transposed(&inner), &nodal_stress), 0.125);
            add(&mut inner_stiffness, &times(&transposed(&inner), &inner_stress), 0.125);
        }
        // 内部模式不和邻居相连，在单元里先消掉。
        let mut response = coupling;
        solve(&mut inner_stiffness.map(|row| row.to_vec()), &mut response);
        add(&mut stiffness, &times(&transposed(&coupling), &response), -1.0);
        let corner_stress = std::array::from_fn(|c| {
            let (mut nodal, inner) = strains(corner(c).map(|bit| bit as f64));
            add(&mut nodal, &times(&inner, &response), -1.0);
            times(&elastic, &nodal)
        });
        Self { stiffness, corner_stress }
    }
}

/// 列主元消元，结果写回 `right`。奇异时返回 false。
pub fn solve<const N: usize>(matrix: &mut [Vec<f64>], right: &mut [[f64; N]]) -> bool {
    let size = matrix.len();
    for column in 0..size {
        let pivot = (column..size).max_by(|&a, &b| matrix[a][column].abs().total_cmp(&matrix[b][column].abs())).unwrap();
        if matrix[pivot][column].abs() < 1e-300 {
            return false;
        }
        matrix.swap(column, pivot);
        right.swap(column, pivot);
        for row in 0..size {
            let factor = matrix[row][column] / matrix[column][column];
            if row == column || factor == 0.0 {
                continue;
            }
            for k in column..size {
                matrix[row][k] -= factor * matrix[column][k];
            }
            for k in 0..N {
                right[row][k] -= factor * right[column][k];
            }
        }
    }
    for row in 0..size {
        right[row] = right[row].map(|value| value / matrix[row][row]);
    }
    true
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rigid_motion_costs_nothing_and_stretching_is_exact() {
        let element = Element::new(0.3);
        let apply = |motion: &dyn Fn([f64; 3]) -> [f64; 3]| -> [f64; DOFS] {
            let u: [f64; DOFS] = std::array::from_fn(|i| motion(corner(i / 3).map(|b| b as f64))[i % 3]);
            std::array::from_fn(|i| (0..DOFS).map(|j| element.stiffness[i][j] * u[j]).sum())
        };
        for motion in [&(|_: [f64; 3]| [1.0, 2.0, 3.0]) as &dyn Fn([f64; 3]) -> [f64; 3], &|[x, y, _]: [f64; 3]| [-y, x, 0.0]] {
            assert!(apply(motion).iter().all(|f| f.abs() < 1e-12));
        }
        // 沿 x 拉伸千分之一，横向按泊松比收缩：每个角承担四分之一的拉力。
        let force = apply(&|[x, y, z]| [0.001 * x, -0.0003 * y, -0.0003 * z]);
        for (i, f) in force.iter().enumerate() {
            let expected = if i % 3 == 0 { 0.00025 * if corner(i / 3)[0] == 1 { 1.0 } else { -1.0 } } else { 0.0 };
            assert!((f - expected).abs() < 1e-15, "{i} {f}");
        }
    }
}
