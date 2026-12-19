// SPDX-License-Identifier: MPL-2.0
#![forbid(unsafe_code)]
use orbital_math::{compose, transformed_aabb};
use wasm_bindgen::Clamped;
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

#[wasm_bindgen]
pub fn scan_silence(peaks: Clamped<Vec<u8>>, threshold: u8, min_peaks: u32) -> Vec<u32> {
    let mut spans = Vec::new();
    let mut run_start = None;
    for index in 0..=peaks.len() {
        if peaks.get(index).is_some_and(|&peak| peak <= threshold) {
            run_start.get_or_insert(index);
        } else if let Some(start) = run_start.take()
            && index - start >= min_peaks as usize
        {
            spans.extend([start as u32, index as u32]);
        }
    }
    spans
}

#[wasm_bindgen]
pub fn reduce_peaks(
    samples: &[f32],
    channels: u32,
    frame_offset: f64,
    frames_per_peak: f64,
) -> Result<Vec<f64>, String> {
    let mut maxima = peak_maxima(samples, channels, frame_offset, frames_per_peak)?;
    for max in &mut maxima {
        *max = max.sqrt();
    }
    Ok(maxima)
}

#[wasm_bindgen]
pub fn reduce_peak_bytes(
    samples: &[f32],
    channels: u32,
    frame_offset: f64,
    frames_per_peak: f64,
) -> Result<Vec<u8>, String> {
    peak_maxima(samples, channels, frame_offset, frames_per_peak)?
        .into_iter()
        .map(|max| {
            if max.is_nan() {
                return Err("NaN in peak block".into());
            }
            // Rust truncates positive floats and saturates out-of-range values.
            Ok((255. * max.sqrt()) as u8)
        })
        .collect()
}

fn peak_maxima(
    samples: &[f32],
    channels: u32,
    frame_offset: f64,
    frames_per_peak: f64,
) -> Result<Vec<f64>, String> {
    let channels = channels as usize;
    if channels == 0
        || !samples.len().is_multiple_of(channels)
        || !frame_offset.is_finite()
        || frame_offset < 0.
        || frame_offset.fract() != 0.
        || !frames_per_peak.is_finite()
        || frames_per_peak <= 0.
    {
        return Err("peak block layout".into());
    }
    if samples.is_empty() {
        return Ok(Vec::new());
    }

    let last_frame = frame_offset + (samples.len() / channels - 1) as f64;
    let first_peak = (frame_offset / frames_per_peak).floor();
    let last_peak = (last_frame / frames_per_peak).floor();
    let span = last_peak - first_peak;
    if last_frame >= (1u64 << 53) as f64 || !span.is_finite() || span >= (1 << 20) as f64 {
        return Err("peak block range".into());
    }

    let mut maxima = vec![0f64; span as usize + 1];
    for (index, frame) in samples.chunks_exact(channels).enumerate() {
        let bin = ((frame_offset + index as f64) / frames_per_peak).floor() - first_peak;
        let max = &mut maxima[bin as usize];
        for &value in frame {
            let abs = f64::from(value).abs();
            if abs.is_nan() || abs > *max {
                *max = abs;
            }
        }
    }
    Ok(maxima)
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
