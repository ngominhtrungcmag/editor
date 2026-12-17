// SPDX-License-Identifier: MPL-2.0

pub(crate) struct Wav<'a> {
    pub rate: u32,
    pub channels: u16,
    pub frames: u32,
    pcm: &'a [u8],
}

pub(crate) fn u16_at(bytes: &[u8]) -> u16 {
    u16::from_le_bytes(bytes[..2].try_into().unwrap())
}

pub(crate) fn u32_at(bytes: &[u8]) -> u32 {
    u32::from_le_bytes(bytes[..4].try_into().unwrap())
}

impl<'a> Wav<'a> {
    pub fn parse(bytes: &'a [u8]) -> Option<Self> {
        if bytes.len() < 12
            || &bytes[..4] != b"RIFF"
            || &bytes[8..12] != b"WAVE"
            || u32_at(&bytes[4..]) as usize != bytes.len() - 8
        {
            return None;
        }
        let mut rest = &bytes[12..];
        let mut format = None;
        let mut pcm = None;
        while !rest.is_empty() {
            let header = rest.get(..8)?;
            let size = u32_at(&header[4..]) as usize;
            let body = &rest[8..];
            let chunk = body.get(..size)?;
            match &header[..4] {
                b"fmt " if format.is_none() => format = Some(chunk),
                b"data" if pcm.is_none() => pcm = Some(chunk),
                b"fmt " | b"data" => return None,
                _ => {}
            }
            rest = body.get(size..)?.get(size % 2..)?;
        }

        let format = format?;
        let pcm = pcm?;
        if format.len() != 16 || u16_at(format) != 1 || u16_at(&format[14..]) != 16 {
            return None;
        }
        let channels = u16_at(&format[2..]);
        let rate = u32_at(&format[4..]);
        if !matches!(channels, 1 | 2) || !(8_000..=192_000).contains(&rate) {
            return None;
        }
        let stride = channels * 2;
        if u16_at(&format[12..]) != stride
            || u32_at(&format[8..]) != rate * u32::from(stride)
            || pcm.is_empty()
            || !pcm.len().is_multiple_of(usize::from(stride))
        {
            return None;
        }
        Some(Self {
            rate,
            channels,
            frames: (pcm.len() / usize::from(stride)) as u32,
            pcm,
        })
    }

    pub fn slice(&self, start: u32, end: u32) -> Option<&'a [u8]> {
        if start >= end || end > self.frames {
            return None;
        }
        let stride = usize::from(self.channels) * 2;
        self.pcm.get(start as usize * stride..end as usize * stride)
    }

    pub fn analysis(&self, start: u32, end: u32, peaks_per_second: u32) -> Option<Vec<u8>> {
        if !(1..=1000).contains(&peaks_per_second) {
            return None;
        }
        let pcm = self.slice(start, end)?;
        let frames_per_peak = f64::from(self.rate) / f64::from(peaks_per_second);
        let count = (f64::from(end - start - 1) / frames_per_peak).floor() as usize + 1;
        if count > 65_536 {
            return None;
        }

        let mut out = Vec::with_capacity(4 + count);
        out.extend_from_slice(&(count as u32).to_le_bytes());
        let mut current = 0;
        let mut max = 0;
        for (frame, samples) in pcm.chunks_exact(usize::from(self.channels) * 2).enumerate() {
            let peak = (frame as f64 / frames_per_peak).floor() as usize;
            if peak != current {
                out.push(scale(max));
                max = 0;
                current = peak;
            }
            for &sample in samples.as_chunks::<2>().0 {
                max = max.max(i16::from_le_bytes(sample).unsigned_abs());
            }
        }
        out.push(scale(max));

        let min_silence = (peaks_per_second * 2 + 2) / 5;
        let mut run_start = None;
        for i in 0..=count {
            if i < count && out[4 + i] <= 12 {
                run_start.get_or_insert(i as u32);
            } else if let Some(start) = run_start.take()
                && i as u32 - start >= min_silence
            {
                out.extend_from_slice(&start.to_le_bytes());
                out.extend_from_slice(&(i as u32).to_le_bytes());
            }
        }
        Some(out)
    }
}

fn scale(max: u16) -> u8 {
    (255.0 * (f64::from(max) / 32768.0).sqrt()).floor() as u8
}
