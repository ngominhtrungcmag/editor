use std::{
    io::{self, Read, Write},
    net::{Ipv4Addr, SocketAddrV4, TcpStream},
    time::{Duration, Instant},
};

use super::{Error, Transport};

const HEADER_LIMIT: usize = 8192;
const POLL_INTERVAL: Duration = Duration::from_millis(25);

pub(super) struct Loopback(pub(super) u16);

impl Transport for Loopback {
    fn port(&self) -> u16 {
        self.0
    }

    fn get(
        &self,
        path: &str,
        limit: u64,
        deadline: Instant,
        cancelled: &dyn Fn() -> bool,
        sink: &mut dyn FnMut(&[u8]) -> io::Result<()>,
    ) -> Result<(), Error> {
        let address = SocketAddrV4::new(Ipv4Addr::LOCALHOST, self.0);
        let mut stream =
            TcpStream::connect_timeout(&address.into(), remaining(deadline, cancelled)?)?;
        stream.set_write_timeout(Some(remaining(deadline, cancelled)?.min(POLL_INTERVAL)))?;
        write!(
            stream,
            "GET {path} HTTP/1.1\r\nHost: {address}\r\nConnection: close\r\n\r\n"
        )?;
        let mut read = |buffer: &mut [u8]| loop {
            stream.set_read_timeout(Some(remaining(deadline, cancelled)?.min(POLL_INTERVAL)))?;
            match stream.read(buffer) {
                Err(error)
                    if matches!(
                        error.kind(),
                        io::ErrorKind::WouldBlock
                            | io::ErrorKind::TimedOut
                            | io::ErrorKind::Interrupted
                    ) => {}
                result => break result.map_err(Error::from),
            }
        };

        // shortcut: fixture responses use one Content-Length, add framing support only if the mock protocol changes.
        let mut header = [0; HEADER_LIMIT];
        let mut end = 0;
        let (start, length) = loop {
            if end == header.len() {
                return Err(Error::Limit);
            }
            let received = read(&mut header[end..])?;
            if received == 0 {
                return Err(Error::Http);
            }
            end += received;
            let mut fields = [httparse::EMPTY_HEADER; 32];
            let mut response = httparse::Response::new(&mut fields);
            if let httparse::Status::Complete(start) =
                response.parse(&header[..end]).map_err(|_| Error::Http)?
            {
                let status = response.code.ok_or(Error::Http)?;
                if status != 200 {
                    return Err(Error::Status(status));
                }
                let mut lengths = response
                    .headers
                    .iter()
                    .filter(|field| field.name.eq_ignore_ascii_case("Content-Length"));
                let value = lengths.next().ok_or(Error::Http)?.value;
                if lengths.next().is_some()
                    || response
                        .headers
                        .iter()
                        .any(|field| field.name.eq_ignore_ascii_case("Transfer-Encoding"))
                    || value.is_empty()
                    || !value.iter().all(u8::is_ascii_digit)
                {
                    return Err(Error::Http);
                }
                let length: u64 = std::str::from_utf8(value)
                    .map_err(|_| Error::Http)?
                    .parse()
                    .map_err(|_| Error::Limit)?;
                break (start, length);
            }
        };
        let initial = (end - start) as u64;
        if length > limit {
            return Err(Error::Limit);
        }
        if initial > length {
            return Err(Error::Http);
        }
        sink(&header[start..end])?;
        let mut left = length - initial;
        while left > 0 {
            let chunk = left.min(header.len() as u64) as usize;
            let received = read(&mut header[..chunk])?;
            if received == 0 {
                return Err(io::Error::from(io::ErrorKind::UnexpectedEof).into());
            }
            sink(&header[..received])?;
            left -= received as u64;
        }
        if read(&mut header[..1])? != 0 {
            return Err(Error::Http);
        }
        remaining(deadline, cancelled)?;
        Ok(())
    }
}

fn remaining(deadline: Instant, cancelled: &dyn Fn() -> bool) -> Result<Duration, Error> {
    if cancelled() {
        return Err(Error::Cancelled);
    }
    deadline
        .checked_duration_since(Instant::now())
        .filter(|time| !time.is_zero())
        .ok_or(Error::Timeout)
}
