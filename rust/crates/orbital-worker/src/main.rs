// SPDX-License-Identifier: MPL-2.0

mod wav;

use std::io::{self, ErrorKind, Read, Write};
use std::time::{SystemTime, UNIX_EPOCH};
use wav::{Wav, u32_at};

const MAX_WAV: usize = 16 * 1024 * 1024;
const MAX_REQUEST: usize = MAX_WAV + 18 + 64 + 12;
const MAX_DEADLINE_MS: u64 = 30_000;

enum JobError {
    Invalid = 1,
    Deadline = 2,
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

fn write_frame(out: &mut impl Write, parts: &[&[u8]]) -> io::Result<()> {
    let length: usize = parts.iter().map(|part| part.len()).sum();
    out.write_all(&(length as u32).to_le_bytes())?;
    for part in parts {
        out.write_all(part)?;
    }
    out.flush()
}

fn process(request: &[u8], out: &mut impl Write) -> io::Result<()> {
    let operation = request[0];
    let request_id = &request[1..5];
    let deadline = u64::from_le_bytes(request[9..17].try_into().unwrap());
    let project_length = usize::from(request[17]);
    let mut response = [0; 6];
    response[0] = 1;
    response[1..5].copy_from_slice(request_id);
    let result = (|| {
        let project = request
            .get(18..18 + project_length)
            .ok_or(JobError::Invalid)?;
        if u32_at(request_id) == 0
            || project.is_empty()
            || project.len() > 64
            || !project
                .iter()
                .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'-'))
        {
            return Err(JobError::Invalid);
        }
        let timestamp = now_ms();
        if deadline > timestamp + MAX_DEADLINE_MS {
            return Err(JobError::Invalid);
        }
        if deadline <= timestamp {
            return Err(JobError::Deadline);
        }
        let data = &request[18 + project_length..];
        let options_length = match operation {
            1 => 0,
            2 => 8,
            3 => 12,
            _ => return Err(JobError::Invalid),
        };
        let options = data.get(..options_length).ok_or(JobError::Invalid)?;
        let bytes = &data[options_length..];
        if bytes.len() > MAX_WAV {
            return Err(JobError::Invalid);
        }
        let wav = Wav::parse(bytes).ok_or(JobError::Invalid)?;
        let mut metadata = [0; 10];
        metadata[..4].copy_from_slice(&wav.rate.to_le_bytes());
        metadata[4..6].copy_from_slice(&wav.channels.to_le_bytes());
        metadata[6..].copy_from_slice(&wav.frames.to_le_bytes());
        let analysis;
        let payload = match operation {
            1 => &[][..],
            2 => {
                let start = u32_at(options);
                let end = u32_at(&options[4..]);
                if end.saturating_sub(start) > 65_536 {
                    return Err(JobError::Invalid);
                }
                wav.slice(start, end).ok_or(JobError::Invalid)?
            }
            3 => {
                analysis = wav
                    .analysis(
                        u32_at(options),
                        u32_at(&options[4..]),
                        u32_at(&options[8..]),
                    )
                    .ok_or(JobError::Invalid)?;
                &analysis
            }
            _ => unreachable!(),
        };
        if deadline <= now_ms() {
            return Err(JobError::Deadline);
        }
        Ok(write_frame(out, &[&response, &metadata, payload]))
    })();
    match result {
        Ok(result) => result,
        Err(error) => {
            response[5] = error as u8;
            write_frame(out, &[&response])
        }
    }
}

fn run() -> io::Result<()> {
    let mut input = io::stdin().lock();
    let mut output = io::stdout().lock();
    let build = concat!("orbital-worker/", env!("CARGO_PKG_VERSION"));
    let identity = format!(
        "{build}\0{}\0{}",
        std::env::consts::OS,
        std::env::consts::ARCH
    );
    write_frame(&mut output, &[&[0, 1, 0b111], identity.as_bytes()])?;

    loop {
        let mut length = [0; 4];
        loop {
            match input.read(&mut length[..1]) {
                Ok(0) => return Ok(()),
                Ok(_) => break,
                Err(error) if error.kind() == ErrorKind::Interrupted => continue,
                Err(error) => return Err(error),
            }
        }
        input.read_exact(&mut length[1..])?;
        let length = u32_at(&length) as usize;
        if !(18..=MAX_REQUEST).contains(&length) {
            return Err(ErrorKind::InvalidData.into());
        }
        let mut request = vec![0; length];
        input.read_exact(&mut request)?;
        process(&request, &mut output)?;
    }
}

fn main() -> std::process::ExitCode {
    match run() {
        Ok(()) => std::process::ExitCode::SUCCESS,
        Err(_) => std::process::ExitCode::FAILURE,
    }
}
