// SPDX-License-Identifier: MPL-2.0
#![forbid(unsafe_code)]
use orbital_math::{compose, transformed_aabb};
use wasm_bindgen::prelude::*;
#[cfg(feature = "parity")]
mod probe;

#[wasm_bindgen]
pub fn abi_version() -> u32 {
    1
}

#[wasm_bindgen]
pub fn compose_batch(input: &[f64]) -> Result<Vec<f64>, String> {
    if !input.len().is_multiple_of(9) {
        return Err("compose stride".into());
    }
    Ok(input
        .as_chunks::<9>()
        .0
        .iter()
        .flat_map(|&row| compose(row))
        .collect())
}
#[wasm_bindgen]
pub fn bounds_batch(input: &[f64]) -> Result<Vec<f64>, String> {
    if !input.len().is_multiple_of(8) {
        return Err("bounds stride".into());
    }
    Ok(input
        .as_chunks::<8>()
        .0
        .iter()
        .flat_map(|&[a, b, c, d, e, f, w, h]| transformed_aabb([a, b, c, d, e, f], w, h))
        .collect())
}

#[cfg(feature = "parity")]
#[wasm_bindgen]
pub fn kernel(input: &[f64], loops: u32) -> f64 {
    let mut sum = 0.;
    for _ in 0..loops {
        for &row in input.as_chunks::<9>().0 {
            sum += std::hint::black_box(compose(std::hint::black_box(row)))[4];
        }
    }
    sum
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn invalid() {
        assert!(compose_batch(&[0.; 8]).is_err());
        assert!(bounds_batch(&[0.; 9]).is_err());
        assert!(compose_batch(&[]).unwrap().is_empty());
    }
}
