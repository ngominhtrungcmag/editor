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
#if TAURI_LOCAL_AI
import CoreML
#endif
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
      #if TAURI_LOCAL_AI
      if file == nil && Date().timeIntervalSince(lastBuffer) > 12 {
        failure = "The installed voice did not start."
        break
      }
      #endif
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
  #if TAURI_LOCAL_AI
  guard let source = CGImageSourceCreateWithURL(input as CFURL, nil), boundedImage(source, scale: 1) else {
    throw localProblem("Invalid image or image dimensions exceed the local processing limit.")
  }
  #endif
  let handler = VNImageRequestHandler(url: input)
  let request = VNGenerateForegroundInstanceMaskRequest()
  #if TAURI_LOCAL_AI
  try performCutout(handler, request)
  #else
  try handler.perform([request])
  #endif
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

#if TAURI_LOCAL_AI
func performCutout(_ handler: VNImageRequestHandler, _ request: VNGenerateForegroundInstanceMaskRequest) throws {
  do {
    try handler.perform([request])
  } catch {
    for (stage, devices) in try request.supportedComputeStageDevices {
      guard let cpu = devices.first(where: { if case .cpu = $0 { return true }; return false }) else { throw error }
      request.setComputeDevice(cpu, for: stage)
    }
    try handler.perform([request])
  }
}

func cutoutAvailable() -> Bool {
  let pixel = CIImage(color: CIColor(red: 0.5, green: 0.5, blue: 0.5))
    .cropped(to: CGRect(x: 0, y: 0, width: 512, height: 512))
  return (try? performCutout(VNImageRequestHandler(ciImage: pixel), VNGenerateForegroundInstanceMaskRequest())) != nil
}

func localProblem(_ message: String) -> NSError {
  NSError(domain: "apple-ai", code: 1, userInfo: [NSLocalizedDescriptionKey: message])
}

func boundedImage(_ source: CGImageSource, scale: Int) -> Bool {
  guard let properties = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
        let width = properties[kCGImagePropertyPixelWidth] as? Int,
        let height = properties[kCGImagePropertyPixelHeight] as? Int,
        (1...8192 / scale).contains(width), (1...8192 / scale).contains(height) else { return false }
  return width * height * scale * scale <= 16_777_216
}
#endif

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
  #if TAURI_LOCAL_AI
  guard boundedImage(source, scale: scale) else { throw localProblem("Upscaled image exceeds the local processing limit.") }
  #endif
  #if TAURI_LOCAL_AI
  let imageOptions = [
    kCGImageSourceCreateThumbnailFromImageAlways: true,
    kCGImageSourceCreateThumbnailWithTransform: true,
    kCGImageSourceThumbnailMaxPixelSize: 8192 / scale,
  ] as CFDictionary
  guard let image = CGImageSourceCreateThumbnailAtIndex(source, 0, imageOptions) else { throw problem(6, "Could not read the image.") }
  #else
  guard let image = CGImageSourceCreateImageAtIndex(source, 0, nil) else { throw problem(6, "Could not read the image.") }
  #endif
  guard let config = VTSuperResolutionScalerConfiguration(frameWidth: image.width, frameHeight: image.height, scaleFactor: scale, inputType: .image, usePrecomputedFlow: false, qualityPrioritization: .normal, revision: .revision1) else {
    throw problem(7, "The image size is not supported for \(scale)x upscaling.")
  }
  if config.configurationModelStatus != .ready {
    #if TAURI_LOCAL_AI
    throw localProblem("The Apple upscaling model is not installed for this image size.")
    #else
    try await config.downloadConfigurationModel()
    #endif
  }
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
  #if TAURI_LOCAL_AI
  guard context != nil else { throw localProblem("Could not prepare the image pixel buffer.") }
  #endif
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
  if await AssetInventory.status(forModules: [transcriber]) != .installed {
    #if TAURI_LOCAL_AI
    throw localProblem("The Apple transcription model is not installed for this language.")
    #else
    if let request = try await AssetInventory.assetInstallationRequest(supporting: [transcriber]) {
      try await request.downloadAndInstall()
    }
    #endif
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
  #if TAURI_LOCAL_AI
  let voices = Array(Set(AVSpeechSynthesisVoice.speechVoices().map(\.language))).sorted()
  var locales: [String] = []
  var reasons: [String: String] = [:]
  if voices.isEmpty { reasons["speech"] = "No installed speech voices." }
  let cutout = cutoutAvailable()
  if !cutout { reasons["removeBackground"] = "The Vision foreground model is unavailable on this Mac." }
  if #available(macOS 26, *) {
    for locale in await SpeechTranscriber.installedLocales {
      if await AssetInventory.status(forModules: [speechTranscriber(for: locale)]) == .installed {
        locales.append(locale.identifier(.bcp47))
      }
    }
    locales.sort()
    if locales.isEmpty {
      reasons["transcribe"] = await speechAvailable() ? "No transcription language model is installed." : "This Mac does not support Apple transcription."
    }
    if factors.isEmpty { reasons["upscale"] = "This Mac does not support Apple upscaling." }
    factors = factors.filter { factor in
      VTSuperResolutionScalerConfiguration(frameWidth: 512, frameHeight: 512, scaleFactor: factor, inputType: .image, usePrecomputedFlow: false, qualityPrioritization: .normal, revision: .revision1)?.configurationModelStatus == .ready
    }
    if factors.isEmpty, reasons["upscale"] == nil { reasons["upscale"] = "The Apple upscaling model is not installed." }
  } else {
    reasons["transcribe"] = "Requires macOS 26 or later."
    reasons["upscale"] = "Requires macOS 26 or later."
  }
  emit(["macos": macos, "speech": !voices.isEmpty, "voiceLanguages": voices, "transcribe": !locales.isEmpty, "transcriptionLocales": locales, "removeBackground": cutout, "upscale": factors.contains(4), "upscaleFactors": factors.filter { $0 == 4 }, "reasons": reasons])
  #else
  emit(["macos": macos, "speech": true, "removeBackground": version.majorVersion >= 14, "transcribe": await speechAvailable(), "upscale": !factors.isEmpty, "upscaleFactors": factors])
  #endif
case "speak":
  let text = try String(contentsOfFile: option("text-file"), encoding: .utf8)
  #if TAURI_LOCAL_AI
  guard !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { fail("Enter text to speak.") }
  #endif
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
