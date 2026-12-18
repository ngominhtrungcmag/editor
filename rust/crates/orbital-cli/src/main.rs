use clap::{Parser, Subcommand};

#[derive(Parser, Debug)]
#[command(
    name = "diffusion",
    bin_name = "diffusion",
    version = "0.1.0",
    about = "The Diffusion Studio CLI"
)]
struct Cli {
    #[command(subcommand)]
    command: Option<Command>,
}

#[derive(Subcommand, Debug)]
enum Command {
    Open,
    Mcp,
    Context,
    Capture,
    Export,
    Check,
    Probe,
    Transcribe,
    #[command(alias = "sample")]
    Grab,
    #[command(alias = "film")]
    Filmstrip,
    #[command(alias = "wave")]
    Waveform,
    Listen,
    #[command(alias = "gen")]
    Generate,
    Job,
    Logs,
    Screenshot,
    Window,
    #[command(alias = "issue")]
    Report,
    Fonts,
}

fn main() {
    let cli = Cli::parse();
    if cli.command.is_some() {
        eprintln!("orbital-cli command transport is not enabled in this build");
        std::process::exit(2);
    }
}
