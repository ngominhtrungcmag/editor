// SPDX-License-Identifier: MPL-2.0
use orbital_math::*;
use wasm_bindgen::prelude::*;
#[wasm_bindgen]
pub fn probe(input: &[f64]) -> Vec<f64> {
    let row: [f64; 9] = input.try_into().unwrap();
    let [x, y, r, sx, sy, px, py, kx, ky] = row;
    let m = compose(row);
    let n = translate(px, py);
    let q = rect_to_quad(m, 8., 5.);
    let p = rect_to_quad(n, 1., 1.);
    let bounds = transformed_aabb(m, 8., 5.);
    let mut out = vec![deg_to_rad(x), rad_to_deg(x), clamp(x, y, r)];
    for matrix in [
        identity(),
        m,
        n,
        rotate(r),
        scale(sx, sy),
        skew(kx, ky),
        multiply(m, n),
    ] {
        out.extend(matrix)
    }
    out.extend(decompose(m));
    out.extend(invert(m));
    out.extend(transform_point(m, x, y));
    out.extend(q.into_iter().flatten());
    out.extend(bounds);
    out.extend(quad_center(q));
    out.extend(
        [
            aabbs_intersect(bounds, transformed_aabb(n, 1., 1.)),
            point_in_quad([px, py], q),
            quads_intersect(q, p),
            quad_contains_quad(q, p),
        ]
        .map(f64::from),
    );
    out
}

#[wasm_bindgen]
pub fn copy_batch(input: &[f64]) -> Vec<f64> {
    input[..input.len() / 9 * 6].to_vec()
}
