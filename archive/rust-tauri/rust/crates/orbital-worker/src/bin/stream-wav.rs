// SPDX-License-Identifier: MPL-2.0
#![forbid(unsafe_code)]

#[cfg(any(target_os = "macos", target_os = "linux"))]
use std::fs::File;
#[cfg(any(target_os = "macos", target_os = "linux"))]
use std::io::{self, Read, Write};
#[cfg(any(target_os = "macos", target_os = "linux"))]
use std::os::unix::fs::FileExt;

#[cfg(any(target_os = "macos", target_os = "linux"))]
const BLOCK_BYTES: usize = 64 * 1024;
#[cfg(any(target_os = "macos", target_os = "linux"))]
const MAX_PEAKS: usize = 65_536;
#[cfg(any(target_os = "macos", target_os = "linux"))]
const MAX_CHUNKS: usize = 4096;

#[cfg(any(target_os = "macos", target_os = "linux"))]
struct Wav {
    offset: u64,
    frames: u32,
    rate: u32,
    stride: u16,
}

#[cfg(any(target_os = "macos", target_os = "linux"))]
fn u32_at(bytes: &[u8]) -> u32 {
    u32::from_le_bytes(bytes[..4].try_into().unwrap())
}

#[cfg(any(target_os = "macos", target_os = "linux"))]
fn u16_at(bytes: &[u8]) -> u16 {
    u16::from_le_bytes(bytes[..2].try_into().unwrap())
}

#[cfg(any(target_os = "macos", target_os = "linux"))]
fn invalid() -> io::Error {
    io::ErrorKind::InvalidData.into()
}

#[cfg(any(target_os = "macos", target_os = "linux"))]
impl Wav {
    fn parse(file: &File) -> io::Result<Self> {
        let meta = file.metadata()?;
        if !meta.is_file() {
            return Err(invalid());
        }
        let len = meta.len();
        let mut riff = [0; 12];
        file.read_exact_at(&mut riff, 0)?;
        if &riff[..4] != b"RIFF"
            || &riff[8..] != b"WAVE"
            || u64::from(u32_at(&riff[4..])) + 8 != len
        {
            return Err(invalid());
        }

        let mut cursor = 12;
        let mut format = None;
        let mut data = None;
        for _ in 0..MAX_CHUNKS {
            if cursor == len {
                break;
            }
            if len - cursor < 8 {
                return Err(invalid());
            }
            let mut header = [0; 8];
            file.read_exact_at(&mut header, cursor)?;
            let size = u32_at(&header[4..]);
            let offset = cursor + 8;
            cursor = offset + u64::from(size) + u64::from(size % 2);
            if cursor > len {
                return Err(invalid());
            }
            match &header[..4] {
                b"fmt " if format.is_none() && size == 16 => {
                    let mut bytes = [0; 16];
                    file.read_exact_at(&mut bytes, offset)?;
                    format = Some(bytes);
                }
                b"data" if data.is_none() => data = Some((offset, size)),
                b"fmt " | b"data" | b"ds64" | b"LIST" | b"ID3 " | b"id3 " => return Err(invalid()),
                _ => {}
            }
        }
        let format = format.ok_or_else(invalid)?;
        let (offset, size) = data.ok_or_else(invalid)?;
        let channels = u16_at(&format[2..]);
        let rate = u32_at(&format[4..]);
        let stride = u16_at(&format[12..]);
        if cursor != len
            || u16_at(&format) != 1
            || u16_at(&format[14..]) != 16
            || !matches!(channels, 1 | 2)
            || !(8_000..=192_000).contains(&rate)
            || stride != channels * 2
            || u32_at(&format[8..]) != rate * u32::from(stride)
            || size == 0
            || !size.is_multiple_of(u32::from(stride))
        {
            return Err(invalid());
        }
        Ok(Self {
            offset,
            frames: size / u32::from(stride),
            rate,
            stride,
        })
    }

    fn select_frames(&self, start: f64, end: f64) -> io::Result<(u32, u32)> {
        if start == 0.0 && end == 0.0 {
            return Ok((0, self.frames));
        }
        if !start.is_finite() || !end.is_finite() || start < 0.0 || end <= start {
            return Err(invalid());
        }
        // Match the PCM decoder's seek and repeated timestamp addition.
        const PACKET: u32 = 2048;
        let rate = f64::from(self.rate);
        let mut cursor =
            ((start * rate / f64::from(PACKET)) as u32).min((self.frames - 1) / PACKET) * PACKET;
        let mut selected_start = cursor;
        let mut timestamp = f64::from(cursor) / rate;
        while cursor < self.frames && timestamp < end {
            if timestamp <= start {
                selected_start = cursor;
            }
            let length = PACKET.min(self.frames - cursor);
            cursor += length;
            timestamp += f64::from(length) / rate;
        }
        Ok((selected_start, cursor))
    }

    fn analyze(
        &self,
        file: &File,
        start: u32,
        end: u32,
        rate: u32,
        output: &mut impl Write,
    ) -> io::Result<()> {
        if start > end || end > self.frames || !(1..=1000).contains(&rate) {
            return Err(invalid());
        }
        let frames = end - start;
        let frames_per_peak = f64::from(self.rate) / f64::from(rate);
        let count = if frames == 0 {
            0
        } else {
            (f64::from(frames - 1) / frames_per_peak).floor() as usize + 1
        };
        if count > MAX_PEAKS {
            return Err(invalid());
        }

        let stride = usize::from(self.stride);
        let mut offset = self.offset + u64::from(start) * u64::from(self.stride);
        let mut block = [0; BLOCK_BYTES];
        let mut peaks = Vec::with_capacity(count);
        let mut cursor = 0;
        let mut boundary = peak_boundary(1, frames_per_peak);
        let mut max = 0;
        while cursor < frames {
            let block_start = cursor;
            let block_end = cursor + (frames - cursor).min((BLOCK_BYTES / stride) as u32);
            let bytes = (block_end - cursor) as usize * stride;
            file.read_exact_at(&mut block[..bytes], offset)?;
            while cursor < block_end {
                let end = boundary.min(block_end);
                let samples = &block[(cursor - block_start) as usize * stride
                    ..(end - block_start) as usize * stride];
                for &sample in samples.as_chunks::<2>().0 {
                    max = max.max(i16::from_le_bytes(sample).unsigned_abs());
                }
                cursor = end;
                if cursor == boundary || cursor == frames {
                    peaks.push(scale(max));
                    max = 0;
                    boundary = peak_boundary(peaks.len() + 1, frames_per_peak);
                }
            }
            if block_start == 0 {
                output.write_all(b"B")?;
                output.flush()?;
            }
            offset += bytes as u64;
        }

        let min_silence = (rate * 2 + 2) / 5;
        let mut spans = Vec::new();
        let mut run_start = None;
        for i in 0..=count {
            if peaks.get(i).is_some_and(|&peak| peak <= 12) {
                run_start.get_or_insert(i as u32);
            } else if let Some(start) = run_start.take()
                && i as u32 - start >= min_silence
            {
                spans.extend_from_slice(&start.to_le_bytes());
                spans.extend_from_slice(&(i as u32).to_le_bytes());
            }
        }
        output.write_all(b"R")?;
        output.write_all(&(count as u32).to_le_bytes())?;
        output.write_all(&((spans.len() / 8) as u32).to_le_bytes())?;
        output.write_all(&peaks)?;
        output.write_all(&spans)?;
        output.flush()
    }
}

#[cfg(any(target_os = "macos", target_os = "linux"))]
fn peak_boundary(peak: usize, frames_per_peak: f64) -> u32 {
    let peak = peak as f64;
    let boundary = (peak * frames_per_peak).ceil() as u32;
    // Match division at integer edges even when multiplication rounds differently.
    if f64::from(boundary - 1) / frames_per_peak >= peak {
        boundary - 1
    } else if f64::from(boundary) / frames_per_peak < peak {
        boundary + 1
    } else {
        boundary
    }
}

#[cfg(any(target_os = "macos", target_os = "linux"))]
fn scale(max: u16) -> u8 {
    (255.0 * (f64::from(max) / 32768.0).sqrt()).floor() as u8
}

#[cfg(any(target_os = "macos", target_os = "linux"))]
fn run(input: &mut impl Read, output: &mut impl Write) -> io::Result<()> {
    writeln!(
        output,
        "orbital-stream/2 {} {} {}",
        env!("CARGO_PKG_VERSION"),
        std::env::consts::OS,
        std::env::consts::ARCH,
    )?;
    // shortcut: /dev/fd is POSIX-specific, use a packaged descriptor bridge for other platforms.
    let file = File::open("/dev/fd/3")?;
    let mut request = [0; 20];
    input.read_exact(&mut request)?;
    let rate = u32_at(&request);
    let start = f64::from_le_bytes(request[4..12].try_into().unwrap());
    let end = f64::from_le_bytes(request[12..].try_into().unwrap());
    let wav = Wav::parse(&file)?;
    let (start, end) = wav.select_frames(start, end)?;
    wav.analyze(&file, start, end, rate, output)
}

#[cfg(any(target_os = "macos", target_os = "linux"))]
fn main() -> io::Result<()> {
    let mut output = io::BufWriter::new(io::stdout().lock());
    match run(&mut io::stdin().lock(), &mut output) {
        Ok(()) => Ok(()),
        Err(error)
            if matches!(
                error.kind(),
                io::ErrorKind::InvalidData | io::ErrorKind::UnexpectedEof
            ) =>
        {
            output.write_all(b"I")?;
            output.flush()
        }
        Err(_) => std::process::exit(1),
    }
}

#[cfg(not(any(target_os = "macos", target_os = "linux")))]
fn main() -> std::process::ExitCode {
    std::process::ExitCode::FAILURE
}
