// SPDX-License-Identifier: MPL-2.0
#![forbid(unsafe_code)]
use std::f64::consts::PI;
pub type Matrix = [f64; 6];
pub type Point = [f64; 2];
pub type Quad = [Point; 4];
pub type Bounds = [f64; 4];

pub fn deg_to_rad(v: f64) -> f64 {
    v * (PI / 180.)
}
pub fn rad_to_deg(v: f64) -> f64 {
    v * (180. / PI)
}
// JS Math.min propagates NaN and prefers negative zero.
fn min(a: f64, b: f64) -> f64 {
    if a.is_nan() || b.is_nan() {
        f64::NAN
    } else if a < b || (a == b && a.is_sign_negative()) {
        a
    } else {
        b
    }
}
fn max(a: f64, b: f64) -> f64 {
    -min(-a, -b)
}
pub fn clamp(x: f64, lo: f64, hi: f64) -> f64 {
    min(max(x, lo), hi)
}
pub fn identity() -> Matrix {
    translate(0., 0.)
}
pub fn translate(x: f64, y: f64) -> Matrix {
    [1., 0., 0., 1., x, y]
}
pub fn rotate(angle: f64) -> Matrix {
    let (s, c) = deg_to_rad(angle).sin_cos();
    [c, s, -s, c, 0., 0.]
}
pub fn scale(x: f64, y: f64) -> Matrix {
    [x, 0., 0., y, 0., 0.]
}
pub fn skew(x: f64, y: f64) -> Matrix {
    [1., deg_to_rad(y).tan(), deg_to_rad(x).tan(), 1., 0., 0.]
}
pub fn compose([x, y, r, sx, sy, px, py, kx, ky]: [f64; 9]) -> Matrix {
    let (sin, cos) = deg_to_rad(r).sin_cos();
    let [_, ty, tx, ..] = skew(kx, ky);
    let (u, v, w) = (sx * (1. + tx * ty), ty * sx, tx * sy);
    let (a, b) = (cos * u - sin * v, sin * u + cos * v);
    let (c, d) = (cos * w - sin * sy, sin * w + cos * sy);
    [
        a,
        b,
        c,
        d,
        x + px + a * (-px) + c * (-py),
        y + py + b * (-px) + d * (-py),
    ]
}
pub fn multiply([a, b, c, d, e, f]: Matrix, [g, h, i, j, k, l]: Matrix) -> Matrix {
    [
        a * g + c * h,
        b * g + d * h,
        a * i + c * j,
        b * i + d * j,
        e + a * k + c * l,
        f + b * k + d * l,
    ]
}
pub fn decompose([a, b, c, d, x, y]: Matrix) -> [f64; 7] {
    const EPS: f64 = 1e-12;
    let sx = hypot(a, b);
    if sx < EPS {
        return [x, y, 0., 0., hypot(c, d), 0., 0.];
    }
    let (u, v) = (a / sx, b / sx);
    let angle = v.atan2(u) * 180. / PI;
    let shear = u * c + v * d;
    let mut sy = hypot(c - u * shear, d - v * shear);
    if sy < EPS {
        return [x, y, angle, sx, 0., 0., 0.];
    }
    if a * d - b * c < 0. {
        sy = -sy
    }
    [x, y, angle, sx, sy, (shear / sy).atan() * 180. / PI, 0.]
}
pub fn invert([a, b, c, d, e, f]: Matrix) -> Matrix {
    let inv = 1. / (a * d - b * c);
    [
        d * inv,
        -b * inv,
        -c * inv,
        a * inv,
        (c * f - d * e) * inv,
        (b * e - a * f) * inv,
    ]
}
pub fn transform_point([a, b, c, d, e, f]: Matrix, x: f64, y: f64) -> Point {
    [a * x + c * y + e, b * x + d * y + f]
}
pub fn rect_to_quad(m: Matrix, w: f64, h: f64) -> Quad {
    let [a, b, c, d, e, f] = m;
    [
        [e, f],
        [a * w + e, b * w + f],
        transform_point(m, w, h),
        [c * h + e, d * h + f],
    ]
}
pub fn transformed_aabb(m: Matrix, w: f64, h: f64) -> Bounds {
    let q = rect_to_quad(m, w, h);
    let [mut l, mut t] = q[0];
    let (mut r, mut b) = (l, t);
    for [x, y] in q {
        l = min(l, x);
        t = min(t, y);
        r = max(r, x);
        b = max(b, y)
    }
    [l, t, r, b]
}
pub fn aabbs_intersect(a: Bounds, b: Bounds) -> bool {
    !(a[2] < b[0] || a[0] > b[2] || a[3] < b[1] || a[1] > b[3])
}
pub fn point_in_quad([x, y]: Point, q: Quad) -> bool {
    let mut inside = false;
    let mut prev = q[3];
    for [xi, yi] in q {
        let [xj, yj] = prev;
        if (yi > y) != (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi {
            inside = !inside
        }
        prev = [xi, yi];
    }
    inside
}
pub fn quads_intersect(a: Quad, b: Quad) -> bool {
    a.iter().any(|&p| point_in_quad(p, b)) || b.iter().any(|&p| point_in_quad(p, a))
}
pub fn quad_contains_quad(a: Quad, b: Quad) -> bool {
    b.iter().all(|&p| point_in_quad(p, a))
}
pub fn quad_center([a, b, c, d]: Quad) -> Point {
    [
        (a[0] + b[0] + c[0] + d[0]) / 4.,
        (a[1] + b[1] + c[1] + d[1]) / 4.,
    ]
}

// Match JS normalization before cancellation in the shear residual.
fn hypot(a: f64, b: f64) -> f64 {
    let hi = a.abs().max(b.abs());
    if hi.is_infinite() {
        return hi;
    }
    if a.is_nan() || b.is_nan() {
        return f64::NAN;
    }
    if hi == 0. {
        return 0.;
    }
    let ratio = a.abs().min(b.abs()) / hi;
    hi * (1. + ratio * ratio).sqrt()
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn inverse_roundtrip() {
        for i in 1..=500 {
            let m = compose([i as f64, 3., i as f64 * 11., -2., 1., 8., -7., 40., 1.]);
            for (x, y) in multiply(m, invert(m)).into_iter().zip(identity()) {
                assert!((x - y).abs() < 1e-9)
            }
        }
    }
    #[test]
    fn edge_contract() {
        assert!(invert(scale(0., 1.))[0].is_infinite());
        assert!(invert(scale(0., 1.))[3].is_nan());
        assert!(clamp(f64::NAN, 0., 1.).is_nan());
        assert!(transformed_aabb(identity(), f64::MAX * 2., 1.)[1].is_nan());
        assert!(aabbs_intersect([0., 0., 1., 1.], [1., 1., 2., 2.]));
        assert!(!quads_intersect(
            rect_to_quad(translate(-2., -1.), 4., 2.),
            rect_to_quad(translate(-1., -2.), 2., 4.)
        ));
    }
}
