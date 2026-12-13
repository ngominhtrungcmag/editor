// SPDX-License-Identifier: MPL-2.0
#[path = "../src/probe.rs"]
mod probe;
use std::io::{Read, Write};
fn main() {
    let mut bytes = vec![];
    std::io::stdin().read_to_end(&mut bytes).unwrap();
    let mut out = std::io::stdout().lock();
    for row in bytes.chunks(72) {
        let input: Vec<_> = row
            .chunks(8)
            .map(|b| f64::from_ne_bytes(b.try_into().unwrap()))
            .collect();
        for n in probe::probe(&input) {
            out.write_all(&n.to_ne_bytes()).unwrap()
        }
    }
}
