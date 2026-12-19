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

#[cfg(test)]
mod tests {
    use super::Wav;

    fn wav(chunks: &[(&[u8; 4], &[u8])], channels: u16, rate: u32) -> Vec<u8> {
        let mut body = Vec::new();
        let block_align = channels * 2;
        let byte_rate = rate * u32::from(block_align);
        let mut fmt = Vec::new();
        fmt.extend_from_slice(&1u16.to_le_bytes());
        fmt.extend_from_slice(&channels.to_le_bytes());
        fmt.extend_from_slice(&rate.to_le_bytes());
        fmt.extend_from_slice(&byte_rate.to_le_bytes());
        fmt.extend_from_slice(&block_align.to_le_bytes());
        fmt.extend_from_slice(&16u16.to_le_bytes());
        body.extend_from_slice(b"fmt ");
        body.extend_from_slice(&(fmt.len() as u32).to_le_bytes());
        body.extend_from_slice(&fmt);
        for (kind, data) in chunks {
            body.extend_from_slice(*kind);
            body.extend_from_slice(&(data.len() as u32).to_le_bytes());
            body.extend_from_slice(data);
            if data.len() % 2 != 0 {
                body.push(0);
            }
        }
        let mut out = b"RIFF\0\0\0\0WAVE".to_vec();
        out.extend_from_slice(&body);
        let size = (out.len() - 8) as u32;
        out[4..8].copy_from_slice(&size.to_le_bytes());
        out
    }

    #[test]
    fn accepts_padded_metadata_before_pcm() {
        let junk = b"x";
        let pcm = [0u8, 0, 0, 0, 0xff, 0x7f, 0, 0];
        let bytes = wav(&[(b"JUNK", junk), (b"data", &pcm)], 1, 8_000);
        let parsed = Wav::parse(&bytes).expect("valid padded wav");
        assert_eq!((parsed.rate, parsed.channels, parsed.frames), (8_000, 1, 4));
        assert_eq!(parsed.slice(1, 3).unwrap(), &pcm[2..6]);
    }

    #[test]
    fn rejects_duplicate_format_or_data_chunks() {
        let pcm = [0u8, 0];
        assert!(Wav::parse(&wav(&[(b"data", &pcm), (b"data", &pcm)], 1, 8_000)).is_none());
    }

    #[test]
    fn analysis_reports_scaled_peaks() {
        let pcm = [0u8, 0, 0, 0, 0xff, 0x7f, 0, 0];
        let bytes = wav(&[(b"data", &pcm)], 1, 8_000);
        let parsed = Wav::parse(&bytes).unwrap();
        let result = parsed.analysis(0, 4, 1).unwrap();
        assert_eq!(u32::from_le_bytes(result[..4].try_into().unwrap()), 1);
        assert_eq!(result[4], 254);
    }
}
