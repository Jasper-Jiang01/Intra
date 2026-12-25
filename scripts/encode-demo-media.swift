import AVFoundation
import CoreGraphics
import Foundation
import ImageIO
import UniformTypeIdentifiers

struct ViewBounds: Decodable {
  let x: Double
  let y: Double
  let width: Double
  let height: Double
}

struct FrameMeta: Decodable {
  let index: Int
  let timeMs: Int
  let windowWidth: Double
  let windowHeight: Double
  let viewBounds: ViewBounds?
  let hasView: Bool
}

struct Manifest: Decodable {
  let finalStatus: String?
  let finalGoal: String?
  let finalActor: String?
  let frameCount: Int
  let frames: [FrameMeta]
}

func argValue(_ flag: String, default fallback: String? = nil) -> String? {
  let args = CommandLine.arguments
  if let idx = args.firstIndex(of: flag), idx + 1 < args.count {
    return args[idx + 1]
  }
  return fallback
}

guard
  let framesDir = argValue("--frames-dir"),
  let mp4Path = argValue("--mp4"),
  let gifPath = argValue("--gif")
else {
  fputs(
    "Usage: swift encode-demo-media.swift --frames-dir <dir> --mp4 <out.mp4> --gif <out.gif> [--preview-dir <dir>] [--gif-width 960] [--gif-height 600] [--mp4-width 1440] [--mp4-height 900]\n",
    stderr
  )
  exit(1)
}

let previewDir = argValue("--preview-dir")
let gifWidth = Int(argValue("--gif-width", default: "960")!) ?? 960
let gifHeight = Int(argValue("--gif-height", default: "600")!) ?? 600
let mp4Width = Int(argValue("--mp4-width", default: "1440")!) ?? 1440
let mp4Height = Int(argValue("--mp4-height", default: "900")!) ?? 900

let manifestUrl = URL(fileURLWithPath: framesDir).appendingPathComponent("manifest.json")
let manifestData = try Data(contentsOf: manifestUrl)
let manifest = try JSONDecoder().decode(Manifest.self, from: manifestData)

guard !manifest.frames.isEmpty else {
  fputs("No frames found in manifest.json\n", stderr)
  exit(1)
}

let colorSpace = CGColorSpaceCreateDeviceRGB()
let bgColor = CGColor(red: 0xF4 / 255.0, green: 0xF5 / 255.0, blue: 0xF7 / 255.0, alpha: 1.0)

func loadCGImage(at url: URL) -> CGImage? {
  guard let src = CGImageSourceCreateWithURL(url as CFURL, nil) else { return nil }
  return CGImageSourceCreateImageAtIndex(src, 0, nil)
}

func compositeFrame(_ meta: FrameMeta, width: Int, height: Int) -> CGImage? {
  let prefix = String(format: "frame_%04d", meta.index)
  let shellUrl = URL(fileURLWithPath: framesDir).appendingPathComponent("\(prefix).shell.png")
  guard let shellImg = loadCGImage(at: shellUrl) else { return nil }

  let bitmapInfo = CGImageAlphaInfo.premultipliedFirst.rawValue | CGBitmapInfo.byteOrder32Little.rawValue
  guard let ctx = CGContext(
    data: nil,
    width: width,
    height: height,
    bitsPerComponent: 8,
    bytesPerRow: width * 4,
    space: colorSpace,
    bitmapInfo: bitmapInfo
  ) else {
    return nil
  }

  let outW = CGFloat(width)
  let outH = CGFloat(height)
  ctx.interpolationQuality = .high
  ctx.setFillColor(bgColor)
  ctx.fill(CGRect(x: 0, y: 0, width: outW, height: outH))

  // Draw Electron shell full canvas (standard CG bottom-left origin keeps image upright)
  ctx.draw(shellImg, in: CGRect(x: 0, y: 0, width: outW, height: outH))

  if meta.hasView, let vb = meta.viewBounds, meta.windowWidth > 0, meta.windowHeight > 0 {
    let viewUrl = URL(fileURLWithPath: framesDir).appendingPathComponent("\(prefix).view.png")
    if let viewImg = loadCGImage(at: viewUrl) {
      let sx = outW / CGFloat(meta.windowWidth)
      let sy = outH / CGFloat(meta.windowHeight)
      let rect = CGRect(
        x: CGFloat(vb.x) * sx,
        y: outH - CGFloat(vb.y + vb.height) * sy,
        width: CGFloat(vb.width) * sx,
        height: CGFloat(vb.height) * sy
      )
      ctx.saveGState()
      let radiusX = min(10.0 * sx, rect.width / 2.0)
      let radiusY = min(10.0 * sy, rect.height / 2.0)
      let clipPath = CGPath(roundedRect: rect, cornerWidth: radiusX, cornerHeight: radiusY, transform: nil)
      ctx.addPath(clipPath)
      ctx.clip()
      ctx.draw(viewImg, in: rect)
      ctx.restoreGState()
    }
  }

  return ctx.makeImage()
}

func savePNG(_ image: CGImage, to url: URL) throws {
  guard let dest = CGImageDestinationCreateWithURL(url as CFURL, UTType.png.identifier as CFString, 1, nil) else {
    throw NSError(domain: "encode", code: 2, userInfo: [NSLocalizedDescriptionKey: "Failed to create PNG dest"])
  }
  CGImageDestinationAddImage(dest, image, nil)
  if !CGImageDestinationFinalize(dest) {
    throw NSError(domain: "encode", code: 3, userInfo: [NSLocalizedDescriptionKey: "Failed to finalize PNG"])
  }
}

func makePixelBuffer(from image: CGImage, pool: CVPixelBufferPool) -> CVPixelBuffer? {
  var pb: CVPixelBuffer?
  let status = CVPixelBufferPoolCreatePixelBuffer(kCFAllocatorDefault, pool, &pb)
  guard status == kCVReturnSuccess, let buffer = pb else { return nil }

  CVPixelBufferLockBaseAddress(buffer, [])
  defer { CVPixelBufferUnlockBaseAddress(buffer, []) }

  let width = CVPixelBufferGetWidth(buffer)
  let height = CVPixelBufferGetHeight(buffer)
  let bytesPerRow = CVPixelBufferGetBytesPerRow(buffer)
  let baseAddr = CVPixelBufferGetBaseAddress(buffer)
  let bitmapInfo = CGImageAlphaInfo.premultipliedFirst.rawValue | CGBitmapInfo.byteOrder32Little.rawValue

  guard let ctx = CGContext(
    data: baseAddr,
    width: width,
    height: height,
    bitsPerComponent: 8,
    bytesPerRow: bytesPerRow,
    space: colorSpace,
    bitmapInfo: bitmapInfo
  ) else {
    return nil
  }

  ctx.draw(image, in: CGRect(x: 0, y: 0, width: width, height: height))
  return buffer
}

func thumbnailBytes(_ image: CGImage, tw: Int = 64, th: Int = 40) -> [UInt8] {
  var bytes = [UInt8](repeating: 0, count: tw * th * 4)
  let bitmapInfo = CGImageAlphaInfo.premultipliedFirst.rawValue | CGBitmapInfo.byteOrder32Little.rawValue
  bytes.withUnsafeMutableBytes { raw in
    if let ctx = CGContext(
      data: raw.baseAddress,
      width: tw,
      height: th,
      bitsPerComponent: 8,
      bytesPerRow: tw * 4,
      space: colorSpace,
      bitmapInfo: bitmapInfo
    ) {
      ctx.interpolationQuality = .low
      ctx.draw(image, in: CGRect(x: 0, y: 0, width: tw, height: th))
    }
  }
  return bytes
}

func framesNearlyIdentical(_ a: [UInt8], _ b: [UInt8]) -> Bool {
  guard a.count == b.count else { return false }
  var totalDiff = 0
  let pixels = a.count / 4
  var changedPixels = 0
  for i in stride(from: 0, to: a.count, by: 4) {
    let db = abs(Int(a[i]) - Int(b[i]))
    let dg = abs(Int(a[i + 1]) - Int(b[i + 1]))
    let dr = abs(Int(a[i + 2]) - Int(b[i + 2]))
    let d = dr + dg + db
    if d > 18 {
      changedPixels += 1
    }
    totalDiff += d
  }
  return changedPixels <= 3 && totalDiff < pixels * 2
}

// 1. Save 4 preview keyframes for visual inspection
if let previewDir = previewDir {
  let dirUrl = URL(fileURLWithPath: previewDir)
  try FileManager.default.createDirectory(at: dirUrl, withIntermediateDirectories: true)
  let firstViewIdx = manifest.frames.firstIndex(where: { $0.hasView }) ?? 0
  let midIdx = min(manifest.frames.count - 1, firstViewIdx + Int(Double(manifest.frames.count - 1 - firstViewIdx) * 0.35))
  let lateIdx = min(manifest.frames.count - 1, firstViewIdx + Int(Double(manifest.frames.count - 1 - firstViewIdx) * 0.72))
  let lastIdx = manifest.frames.count - 1

  let picks: [(String, Int)] = [
    ("keyframe_1_start.png", firstViewIdx),
    ("keyframe_2_mid_agents.png", midIdx),
    ("keyframe_3_draft_fill.png", lateIdx),
    ("keyframe_4_final_paused.png", lastIdx),
  ]
  for (name, idx) in picks {
    if let img = compositeFrame(manifest.frames[idx], width: mp4Width, height: mp4Height) {
      try savePNG(img, to: dirUrl.appendingPathComponent(name))
      print("Saved preview \(name) (frame #\(manifest.frames[idx].index), t=\(manifest.frames[idx].timeMs)ms)")
    }
  }
}

// 2. Encode MP4 (H.264)
let mp4Url = URL(fileURLWithPath: mp4Path)
if FileManager.default.fileExists(atPath: mp4Url.path) {
  try FileManager.default.removeItem(at: mp4Url)
}
try FileManager.default.createDirectory(at: mp4Url.deletingLastPathComponent(), withIntermediateDirectories: true)

let writer = try AVAssetWriter(outputURL: mp4Url, fileType: .mp4)
let videoSettings: [String: Any] = [
  AVVideoCodecKey: AVVideoCodecType.h264,
  AVVideoWidthKey: mp4Width,
  AVVideoHeightKey: mp4Height,
  AVVideoCompressionPropertiesKey: [
    AVVideoAverageBitRateKey: 1_800_000,
    AVVideoProfileLevelKey: AVVideoProfileLevelH264HighAutoLevel,
    AVVideoMaxKeyFrameIntervalKey: 30,
  ],
]
let writerInput = AVAssetWriterInput(mediaType: .video, outputSettings: videoSettings)
writerInput.expectsMediaDataInRealTime = false

let sourceAttrs: [String: Any] = [
  kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_32BGRA,
  kCVPixelBufferWidthKey as String: mp4Width,
  kCVPixelBufferHeightKey as String: mp4Height,
]
let adaptor = AVAssetWriterInputPixelBufferAdaptor(
  assetWriterInput: writerInput,
  sourcePixelBufferAttributes: sourceAttrs
)
guard writer.canAdd(writerInput) else {
  fputs("Cannot add AVAssetWriterInput\n", stderr)
  exit(1)
}
writer.add(writerInput)
writer.startWriting()
writer.startSession(atSourceTime: .zero)

let t0 = manifest.frames.first!.timeMs
var lastPtsMs: Int = -1
var lastMp4Image: CGImage?

for meta in manifest.frames {
  guard let img = compositeFrame(meta, width: mp4Width, height: mp4Height) else { continue }
  var ptsMs = max(0, meta.timeMs - t0)
  if ptsMs <= lastPtsMs {
    ptsMs = lastPtsMs + 50
  }
  while !writerInput.isReadyForMoreMediaData {
    Thread.sleep(forTimeInterval: 0.005)
  }
  if let pool = adaptor.pixelBufferPool, let pb = makePixelBuffer(from: img, pool: pool) {
    adaptor.append(pb, withPresentationTime: CMTime(value: Int64(ptsMs), timescale: 1000))
    lastPtsMs = ptsMs
    lastMp4Image = img
  }
}

// Hold final frame so viewers can read the takeover banner cleanly
if let finalImg = lastMp4Image {
  while !writerInput.isReadyForMoreMediaData {
    Thread.sleep(forTimeInterval: 0.005)
  }
  let holdPtsMs = lastPtsMs + 1800
  if let pool = adaptor.pixelBufferPool, let pb = makePixelBuffer(from: finalImg, pool: pool) {
    adaptor.append(pb, withPresentationTime: CMTime(value: Int64(holdPtsMs), timescale: 1000))
    lastPtsMs = holdPtsMs
  }
}

writerInput.markAsFinished()
let sem = DispatchSemaphore(value: 0)
writer.finishWriting { sem.signal() }
sem.wait()
if writer.status != .completed {
  fputs("MP4 export failed: \(String(describing: writer.error))\n", stderr)
  exit(1)
}
print("Encoded MP4: \(mp4Url.path) (duration ~\(String(format: "%.1f", Double(lastPtsMs) / 1000.0))s)")

// 3. Encode deduplicated animated GIF
struct GifFrame {
  let image: CGImage
  var delaySec: Double
  let thumb: [UInt8]
}

var gifFrames: [GifFrame] = []
for i in 0..<manifest.frames.count {
  let meta = manifest.frames[i]
  guard let img = compositeFrame(meta, width: gifWidth, height: gifHeight) else { continue }
  let rawDelaySec: Double
  if i + 1 < manifest.frames.count {
    rawDelaySec = Double(manifest.frames[i + 1].timeMs - meta.timeMs) / 1000.0
  } else {
    rawDelaySec = 2.8
  }
  let clampedDelay = max(0.08, min(3.0, rawDelaySec))
  let thumb = thumbnailBytes(img)
  if var prev = gifFrames.last, framesNearlyIdentical(prev.thumb, thumb) {
    prev.delaySec = min(3.0, prev.delaySec + clampedDelay)
    gifFrames[gifFrames.count - 1] = prev
  } else {
    gifFrames.append(GifFrame(image: img, delaySec: clampedDelay, thumb: thumb))
  }
}
if var last = gifFrames.last {
  last.delaySec = max(last.delaySec, 2.8)
  gifFrames[gifFrames.count - 1] = last
}

let gifUrl = URL(fileURLWithPath: gifPath)
if FileManager.default.fileExists(atPath: gifUrl.path) {
  try FileManager.default.removeItem(at: gifUrl)
}
try FileManager.default.createDirectory(at: gifUrl.deletingLastPathComponent(), withIntermediateDirectories: true)

guard let gifDest = CGImageDestinationCreateWithURL(
  gifUrl as CFURL,
  UTType.gif.identifier as CFString,
  gifFrames.count,
  nil
) else {
  fputs("Failed to create GIF destination\n", stderr)
  exit(1)
}
CGImageDestinationSetProperties(gifDest, [
  kCGImagePropertyGIFDictionary: [
    kCGImagePropertyGIFLoopCount: 0,
  ]
] as CFDictionary)

for f in gifFrames {
  CGImageDestinationAddImage(gifDest, f.image, [
    kCGImagePropertyGIFDictionary: [
      kCGImagePropertyGIFUnclampedDelayTime: f.delaySec,
      kCGImagePropertyGIFDelayTime: f.delaySec,
    ]
  ] as CFDictionary)
}

if !CGImageDestinationFinalize(gifDest) {
  fputs("GIF finalize failed\n", stderr)
  exit(1)
}
let totalGifSec = gifFrames.reduce(0.0) { $0 + $1.delaySec }
print("Encoded GIF: \(gifUrl.path) (\(gifFrames.count) deduplicated frames from \(manifest.frames.count), total ~\(String(format: "%.1f", totalGifSec))s)")
