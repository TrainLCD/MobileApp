use std::io::{self, BufRead, Write};
use trainlcd_imu::Session;

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let mut session = Session::default();
    let mut out = io::BufWriter::new(io::stdout().lock());
    for (i, line) in io::stdin().lock().lines().enumerate() {
        let result = session
            .send(&line?)
            .map_err(|err| format!("event {}: {err}", i + 1))?;
        writeln!(out, "{result}")?;
    }
    out.flush()?;
    Ok(())
}
