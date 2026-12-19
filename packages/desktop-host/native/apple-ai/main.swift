/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// On-device Apple AI for the desktop app: speech synthesis, subject cutout, upscaling and
// transcription. One short-lived process per call; files in/out go through
// paths the main process creates. Success: JSON on stdout, exit 0. Failure:
// {"error": "..."} on stderr, exit 1. Nothing here touches the network except
// macOS's own speech-asset download for transcribe.

import AVFoundation
import CoreImage
import Foundation
import ImageIO
import Speech
import VideoToolbox
import Vision

func fail(_ message: String) -> Never {
  FileHandle.standardError.write(try! JSONSerialization.data(withJSONObject: ["error": message]))
  exit(1)
}

func emit(_ value: [String: Any]) {
  FileHandle.standardOutput.write(try! JSONSerialization.data(withJSONObject: value))
}

var args = Array(CommandLine.arguments.dropFirst())
guard !args.isEmpty else { fail("usage: apple-ai status|speak|remove-background|upscale|transcribe") }
let command = args.removeFirst()
var options: [String: String] = [:]
while args.count >= 2, args[0].hasPrefix("--") {
  options[String(args[0].dropFirst(2))] = args[1]
  args.removeFirst(2)
}
func option(_ name: String) -> String {
  guard let value = options[name], !value.isEmpty else { fail("missing --\(name)") }
  return value
}

let version = ProcessInfo.processInfo.operatingSystemVersion
let macos = "\(version.majorVersion).\(version.minorVersion).\(version.patchVersion)"

func speechAvailable() async -> Bool {
  if #available(macOS 26, *) { return !(await SpeechTranscriber.supportedLocales).isEmpty }
  return false
}

// MARK: speak

final class Speaker: NSObject, AVSpeechSynthesizerDelegate, @unchecked Sendable {
  let synthesizer = AVSpeechSynthesizer()
  var file: AVAudioFile?
  var failure: String?
  var wrote = false

  var finished = false
  var lastBuffer = Date()

  func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, didFinish utterance: AVSpeechUtterance) { finished = true }

  // The synthesizer calls back on the main queue, so spin the run loop instead of suspending it.
  func run(text: String, voice: AVSpeechSynthesisVoice, out: URL) {
    let utterance = AVSpeechUtterance(string: text)
    utterance.voice = voice
    synthesizer.delegate = self
    synthesizer.write(utterance) { buffer in
      guard !self.finished, let pcm = buffer as? AVAudioPCMBuffer else { return }
      if pcm.frameLength == 0 { // the empty buffer ends the stream
        self.finished = true
        return
      }
      do {
        if self.file == nil {
          let format = pcm.format
          self.file = try AVAudioFile(
            forWriting: out,
            settings: [
              AVFormatIDKey: kAudioFormatLinearPCM,
              AVSampleRateKey: format.sampleRate,
              AVNumberOfChannelsKey: format.channelCount,
              AVLinearPCMBitDepthKey: 16,
              AVLinearPCMIsFloatKey: false,
              AVLinearPCMIsBigEndianKey: false,
            ],
            commonFormat: format.commonFormat,
            interleaved: format.isInterleaved)
        }
        self.lastBuffer = Date()
        try self.file?.write(from: pcm)
        self.wrote = true
      } catch {
        self.failure = error.localizedDescription
        self.finished = true
      }
    }
    // Some macOS versions never send the end marker or didFinish: a quiet second after audio started also ends it.
    while !finished && !(file != nil && Date().timeIntervalSince(lastBuffer) > 1.5) {
      RunLoop.current.run(mode: .default, before: Date(timeIntervalSinceNow: 0.05))
    }
    file = nil // closing the file writes the WAV header sizes
  }
}

func bestVoice(for language: String) -> AVSpeechSynthesisVoice? {
  let voices = AVSpeechSynthesisVoice.speechVoices()
  let exact = voices.filter { $0.language == language }
  let base = language.split(separator: "-").first.map(String.init) ?? language
  let loose = voices.filter { $0.language.hasPrefix(base + "-") }
  // Higher quality raw value = better (default < enhanced < premium).
  return (exact.isEmpty ? loose : exact).max { $0.quality.rawValue < $1.quality.rawValue }
}

// MARK: remove-background

func removeBackground(input: URL, output: URL) throws {
  guard #available(macOS 14, *) else { throw NSError(domain: "apple-ai", code: 1, userInfo: [NSLocalizedDescriptionKey: "Background removal needs macOS 14 or later."]) }
  let handler = VNImageRequestHandler(url: input)
  let request = VNGenerateForegroundInstanceMaskRequest()
  try handler.perform([request])
  guard let observation = request.results?.first, !observation.allInstances.isEmpty else {
    throw NSError(domain: "apple-ai", code: 2, userInfo: [NSLocalizedDescriptionKey: "No foreground subject found in the image."])
  }
  let masked = try observation.generateMaskedImage(ofInstances: observation.allInstances, from: handler, croppedToInstancesExtent: false)
  let image = CIImage(cvPixelBuffer: masked)
  let context = CIContext()
  guard let space = CGColorSpace(name: CGColorSpace.sRGB),
        let png = context.pngRepresentation(of: image, format: .RGBA8, colorSpace: space) else {
    throw NSError(domain: "apple-ai", code: 3, userInfo: [NSLocalizedDescriptionKey: "Could not encode the cutout."])
  }
  try png.write(to: output)
}


// MARK: upscale

// VideoToolbox super resolution (image input), macOS 26+. The ML model may need a one-time system download.
@available(macOS 26, *)
func upscaleFactors() -> [Int] {
  guard VTSuperResolutionScalerConfiguration.isSupported else { return [] }
  return VTSuperResolutionScalerConfiguration.supportedScaleFactors.sorted()
}

@available(macOS 26, *)
func upscale(input: URL, scale: Int, output: URL) async throws {
  func problem(_ code: Int, _ message: String) -> NSError { NSError(domain: "apple-ai", code: code, userInfo: [NSLocalizedDescriptionKey: message]) }
  guard upscaleFactors().contains(scale) else { throw problem(5, "This Mac does not offer \(scale)x upscaling.") }
  guard let source = CGImageSourceCreateWithURL(input as CFURL, nil) else { throw problem(6, "Could not read the image.") }
  guard let image = CGImageSourceCreateImageAtIndex(source, 0, nil) else { throw problem(6, "Could not read the image.") }
  guard let config = VTSuperResolutionScalerConfiguration(frameWidth: image.width, frameHeight: image.height, scaleFactor: scale, inputType: .image, usePrecomputedFlow: false, qualityPrioritization: .normal, revision: .revision1) else {
    throw problem(7, "The image size is not supported for \(scale)x upscaling.")
  }
  if config.configurationModelStatus != .ready { try await config.downloadConfigurationModel() }
  func buffer(_ width: Int, _ height: Int, attributes: [String: Any]) throws -> CVPixelBuffer {
    var out: CVPixelBuffer?
    guard CVPixelBufferCreate(nil, width, height, kCVPixelFormatType_32BGRA, attributes as CFDictionary, &out) == kCVReturnSuccess, let out else { throw problem(8, "Could not allocate image memory.") }
    return out
  }
  let sourceBuffer = try buffer(image.width, image.height, attributes: config.sourcePixelBufferAttributes)
  CVPixelBufferLockBaseAddress(sourceBuffer, [])
  let context = CGContext(data: CVPixelBufferGetBaseAddress(sourceBuffer), width: image.width, height: image.height, bitsPerComponent: 8, bytesPerRow: CVPixelBufferGetBytesPerRow(sourceBuffer), space: CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: CGImageAlphaInfo.premultipliedFirst.rawValue | CGBitmapInfo.byteOrder32Little.rawValue)
  context?.draw(image, in: CGRect(x: 0, y: 0, width: image.width, height: image.height))
  CVPixelBufferUnlockBaseAddress(sourceBuffer, [])
  guard context != nil else { throw problem(8, "Could not prepare the image pixel buffer.") }
  let destination = try buffer(image.width * scale, image.height * scale, attributes: config.destinationPixelBufferAttributes)
  guard let sourceFrame = VTFrameProcessorFrame(buffer: sourceBuffer, presentationTimeStamp: .zero),
        let destinationFrame = VTFrameProcessorFrame(buffer: destination, presentationTimeStamp: .zero),
        let parameters = VTSuperResolutionScalerParameters(sourceFrame: sourceFrame, previousFrame: nil, previousOutputFrame: nil, opticalFlow: nil, submissionMode: .sequential, destinationFrame: destinationFrame) else {
    throw problem(9, "Could not set up the upscaler.")
  }
  let processor = VTFrameProcessor()
  try processor.startSession(configuration: config)
  defer { processor.endSession() }
  try await processor.process(parameters: parameters)
  guard let space = CGColorSpace(name: CGColorSpace.sRGB),
        let png = CIContext().pngRepresentation(of: CIImage(cvPixelBuffer: destination), format: .RGBA8, colorSpace: space) else { throw problem(3, "Could not encode the result.") }
  try png.write(to: output)
}

// MARK: transcribe

@available(macOS 26, *)
func speechTranscriber(for locale: Locale) -> SpeechTranscriber {
  SpeechTranscriber(locale: locale, transcriptionOptions: [], reportingOptions: [], attributeOptions: [.audioTimeRange])
}

@available(macOS 26, *)
func transcribe(input: URL, locale requested: String?, output: URL) async throws {
  let wanted = Locale(identifier: requested ?? Locale.current.identifier)
  guard let locale = await SpeechTranscriber.supportedLocale(equivalentTo: wanted) else {
    throw NSError(domain: "apple-ai", code: 4, userInfo: [NSLocalizedDescriptionKey: "Transcription does not support \(wanted.identifier) on this Mac."])
  }
  let transcriber = speechTranscriber(for: locale)
  if await AssetInventory.status(forModules: [transcriber]) != .installed,
     let request = try await AssetInventory.assetInstallationRequest(supporting: [transcriber]) {
    try await request.downloadAndInstall()
  }
  let analyzer = SpeechAnalyzer(modules: [transcriber])
  let file = try AVAudioFile(forReading: input)
  let collector = Task { () -> [[String: Any]] in
    var segments: [[String: Any]] = []
    for try await result in transcriber.results {
      let text = String(result.text.characters).trimmingCharacters(in: .whitespacesAndNewlines)
      if text.isEmpty { continue }
      segments.append(["start": result.range.start.seconds, "end": result.range.end.seconds, "text": text])
    }
    return segments
  }
  if let last = try await analyzer.analyzeSequence(from: file) {
    try await analyzer.finalizeAndFinish(through: last)
  } else {
    await analyzer.cancelAndFinishNow()
  }
  let segments = try await collector.value
  let json = try JSONSerialization.data(withJSONObject: ["locale": locale.identifier(.bcp47), "segments": segments])
  try json.write(to: output)
}

// MARK: dispatch

switch command {
case "status":
  var factors: [Int] = []
  if #available(macOS 26, *) { factors = upscaleFactors() }
  emit(["macos": macos, "speech": true, "removeBackground": version.majorVersion >= 14, "transcribe": await speechAvailable(), "upscale": !factors.isEmpty, "upscaleFactors": factors])
case "speak":
  let text = try String(contentsOfFile: option("text-file"), encoding: .utf8)
  guard !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { fail("Enter text to speak.") }
  let language = option("language")
  guard let voice = bestVoice(for: language) else { fail("No installed voice for \(language).") }
  let speaker = Speaker()
  speaker.run(text: text, voice: voice, out: URL(fileURLWithPath: option("out")))
  if let message = speaker.failure { fail(message) }
  guard speaker.wrote else { fail("The voice produced no audio.") }
  emit(["voice": voice.identifier, "language": voice.language])
case "remove-background":
  do { try removeBackground(input: URL(fileURLWithPath: option("in")), output: URL(fileURLWithPath: option("out"))) } catch { fail(error.localizedDescription) }
  emit(["ok": true])
case "upscale":
  guard #available(macOS 26, *) else { fail("Upscaling needs macOS 26 or later.") }
  guard let scale = Int(option("scale")) else { fail("invalid --scale") }
  do { try await upscale(input: URL(fileURLWithPath: option("in")), scale: scale, output: URL(fileURLWithPath: option("out"))) } catch { fail(error.localizedDescription) }
  emit(["ok": true])
case "transcribe":
  guard #available(macOS 26, *) else { fail("Transcription needs macOS 26 or later.") }
  do { try await transcribe(input: URL(fileURLWithPath: option("in")), locale: options["locale"], output: URL(fileURLWithPath: option("out"))) } catch { fail(error.localizedDescription) }
  emit(["ok": true])
default:
  fail("unknown command \(command)")
}
