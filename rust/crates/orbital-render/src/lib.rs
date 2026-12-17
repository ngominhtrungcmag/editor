// SPDX-License-Identifier: MPL-2.0
use wasm_bindgen::prelude::*;

type Point = [f64; 2];
type Color = [f64; 4];
type Matrix = [f64; 6];

const MAX_SHAPES: usize = 128;
const MAX_PATH_POINTS: usize = 32;
const HEADER: usize = 17;
const LIMIT: f64 = 8192.0;
const EPSILON: f64 = 1e-7;

#[wasm_bindgen]
pub fn abi_version() -> u32 {
    1
}

/// Ordered shape records: kind, affine matrix, straight RGBA fill and stroke,
/// stroke width, point count, then dimensions (primitives) or pairs (path).
/// Output is one triangle list, interleaved xy and premultiplied RGBA.
#[wasm_bindgen]
pub fn tessellate(mut input: &[f64]) -> Result<Vec<f32>, String> {
    if input.len() > MAX_SHAPES * (HEADER + MAX_PATH_POINTS * 2) {
        return Err("batch too large".into());
    }
    let mut batch = Vec::new();
    for _ in 0..MAX_SHAPES {
        if input.is_empty() {
            return Ok(batch);
        }
        let (header, rest) = input.split_at_checked(HEADER).ok_or("truncated shape")?;
        if header.iter().any(|n| !n.is_finite()) {
            return Err("invalid shape header".into());
        }
        let matrix: Matrix = header[1..7].try_into().unwrap();
        if matrix.iter().any(|n| n.abs() > LIMIT)
            || (matrix[0] * matrix[3] - matrix[1] * matrix[2]).abs() < EPSILON
        {
            return Err("unsupported transform".into());
        }
        let fill: Color = header[7..11].try_into().unwrap();
        let stroke: Color = header[11..15].try_into().unwrap();
        let width = header[15];
        if fill.iter().chain(&stroke).any(|c| !(0.0..=1.0).contains(c))
            || !(0.0..=512.0).contains(&width)
            || (stroke[3] > 0.0 && width == 0.0)
        {
            return Err("invalid paint".into());
        }
        let count = header[16];
        let length = match header[0] {
            0.0 | 1.0 if count == 0.0 => 2,
            2.0 if count.fract() == 0.0 && (3.0..=MAX_PATH_POINTS as f64).contains(&count) => {
                count as usize * 2
            }
            _ => return Err("unsupported shape".into()),
        };
        let (data, rest) = rest.split_at_checked(length).ok_or("truncated geometry")?;
        input = rest;
        if data.iter().any(|n| !n.is_finite() || n.abs() > LIMIT) {
            return Err("invalid geometry".into());
        }
        let outline = outline(header[0], data, matrix, width)?;
        let mut mesh = Mesh {
            matrix,
            vertices: &mut batch,
        };
        for edge in outline[1..].windows(2) {
            mesh.triangle([outline[0], edge[0], edge[1]], fill)?;
        }
        if width > 0.0 {
            stroke_ring(&outline, width / 2.0, stroke, &mut mesh)?;
        }
    }
    if input.is_empty() {
        Ok(batch)
    } else {
        Err("too many shapes".into())
    }
}

fn outline(
    kind: f64,
    data: &[f64],
    matrix: Matrix,
    stroke_width: f64,
) -> Result<Vec<Point>, &'static str> {
    if kind == 2.0 {
        let mut points: Vec<Point> = data.as_chunks::<2>().0.to_vec();
        if cross(sub(points[1], points[0]), sub(points[2], points[1])) < 0.0 {
            points.reverse();
        }
        // Every other point must lie strictly inside each directed edge.
        // This also excludes duplicate vertices and self-intersecting stars.
        for (i, (a, b)) in edges(&points).enumerate() {
            for (j, p) in points.iter().enumerate() {
                if j != i && j != (i + 1) % points.len() && cross(sub(b, a), sub(*p, a)) <= EPSILON
                {
                    return Err("path must be strictly convex");
                }
            }
        }
        return Ok(points);
    }
    let (w, h) = (data[0], data[1]);
    if w < 0.01 || h < 0.01 {
        return Err("invalid dimensions");
    }
    if kind == 0.0 {
        return Ok(vec![[0.0, 0.0], [w, 0.0], [w, h], [0.0, h]]);
    }
    // Keep the transformed axis limits and bound the full ellipse along both
    // output axes. Each row also projects the circular stroke offset.
    let [a, b, c, d, _, _] = matrix;
    let width = (a * w).hypot(c * h) + stroke_width * a.hypot(c);
    let height = (b * w).hypot(d * h) + stroke_width * b.hypot(d);
    if width.max(height).max(a.hypot(b) * w).max(c.hypot(d) * h) > 512.0 {
        return Err("ellipse exceeds tessellation limit");
    }
    Ok((0..128)
        .map(|i| {
            let (sin, cos) = (std::f64::consts::TAU * f64::from(i) / 128.0).sin_cos();
            [w * (1.0 + cos) / 2.0, h * (1.0 + sin) / 2.0]
        })
        .collect())
}

fn edges(points: &[Point]) -> impl Iterator<Item = (Point, Point)> {
    points
        .iter()
        .copied()
        .zip(points.iter().copied().cycle().skip(1))
}

fn sub(a: Point, b: Point) -> Point {
    [a[0] - b[0], a[1] - b[1]]
}

fn cross(a: Point, b: Point) -> f64 {
    a[0] * b[1] - a[1] * b[0]
}

fn stroke_ring(
    outline: &[Point],
    half_width: f64,
    color: Color,
    mesh: &mut Mesh<'_>,
) -> Result<(), &'static str> {
    let normals: Vec<Point> = edges(outline)
        .map(|(a, b)| {
            let [dx, dy] = sub(b, a);
            let length = dx.hypot(dy);
            [-dy / length, dx / length]
        })
        .collect();
    let mut outer = Vec::with_capacity(outline.len());
    let mut inner = Vec::with_capacity(outline.len());
    for (i, [x, y]) in outline.iter().copied().enumerate() {
        let [a, b] = normals[(i + normals.len() - 1) % normals.len()];
        let [c, d] = normals[i];
        let scale = half_width / (1.0 + a * c + b * d);
        let dx = (a + c) * scale;
        let dy = (b + d) * scale;
        if !dx.is_finite() || !dy.is_finite() || dx.hypot(dy) > 10.0 * half_width {
            return Err("stroke exceeds miter limit");
        }
        outer.push([x - dx, y - dy]);
        inner.push([x + dx, y + dy]);
    }
    for (i, ((a, b), normal)) in edges(outline).zip(normals).enumerate() {
        let [dx, dy] = sub(inner[(i + 1) % inner.len()], inner[i]);
        let [edge_x, edge_y] = sub(b, a);
        if inner.iter().any(|p| {
            let [x, y] = sub(*p, a);
            x * normal[0] + y * normal[1] < half_width - EPSILON
        }) || dx * edge_x + dy * edge_y <= EPSILON
        {
            return Err("stroke collapses inset");
        }
    }
    for ((a, b), (c, d)) in edges(&outer).zip(edges(&inner)) {
        mesh.triangle([a, b, c], color)?;
        mesh.triangle([b, d, c], color)?;
    }
    Ok(())
}

struct Mesh<'a> {
    matrix: Matrix,
    vertices: &'a mut Vec<f32>,
}

impl Mesh<'_> {
    fn triangle(
        &mut self,
        points: [Point; 3],
        [red, green, blue, alpha]: Color,
    ) -> Result<(), &'static str> {
        let [a, b, c, d, e, f] = self.matrix;
        for [x, y] in points {
            let x_out = a * x + c * y + e;
            let y_out = b * x + d * y + f;
            if x_out.abs() > LIMIT || y_out.abs() > LIMIT {
                return Err("geometry exceeds coordinate limit");
            }
            if alpha > 0.0 {
                self.vertices.extend(
                    [
                        x_out,
                        y_out,
                        red * alpha,
                        green * alpha,
                        blue * alpha,
                        alpha,
                    ]
                    .map(|v| v as f32),
                );
            }
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tessellates_transformed_rectangle_in_paint_order() {
        let input = [
            0., 2., 0., 0., 1., 10., 20., 1., 0., 0., 0.5, 0., 0., 1., 1., 2., 0., 4., 5.,
        ];
        let vertices = tessellate(&input).unwrap();
        assert_eq!(vertices.len(), (2 + 8) * 3 * 6);
        assert_eq!(&vertices[..6], &[10., 20., 0.5, 0., 0., 0.5]);
        assert_eq!(&vertices[36..42], &[8., 19., 0., 0., 1., 1.]);
        assert!(tessellate(&input[..input.len() - 1]).is_err());
        let mut bad = input;
        bad[15] = 10.;
        assert!(tessellate(&bad).is_err());
        bad[15] = f64::NAN;
        assert!(tessellate(&bad).is_err());
    }

    #[test]
    fn rejects_crossed_path_and_accepts_either_winding() {
        let matrix = [1., 0., 0., 1., 0., 0.];
        assert!(outline(2., &[0., 0., 6., 6., 0., 6., 6., 0.], matrix, 0.).is_err());
        assert!(outline(2., &[0., 0., 0., 6., 6., 6., 6., 0.], matrix, 0.).is_ok());
    }

    #[test]
    fn bounds_ellipse_on_both_output_axes_with_stroke() {
        for matrix in [[1., 0., 1., 0.25, 0., 0.], [0., 1., 0.25, 1., 0., 0.]] {
            assert!(outline(1., &[400., 400.], matrix, 0.).is_err());
            assert!(outline(1., &[360., 360.], matrix, 2.).is_ok());
            assert!(outline(1., &[360., 360.], matrix, 3.).is_err());
        }
    }
}
