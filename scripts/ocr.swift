// Usage: swift scripts/ocr.swift <image>...
// Prints one JSON object per image: { file, width, height, lines: [{ text, x, y, w, h }] }
// Coordinates are normalized 0..1 with y measured from the TOP of the image.
import Foundation
import Vision
import AppKit

struct Line: Codable { let text: String; let x, y, w, h: Double }
struct Result: Codable { let file: String; let width, height: Int; let lines: [Line] }

let encoder = JSONEncoder()
for path in CommandLine.arguments.dropFirst() {
    guard let img = NSImage(contentsOfFile: path),
          let cg = img.cgImage(forProposedRect: nil, context: nil, hints: nil) else {
        FileHandle.standardError.write("cannot read \(path)\n".data(using: .utf8)!)
        continue
    }
    let req = VNRecognizeTextRequest()
    req.recognitionLevel = .accurate
    req.usesLanguageCorrection = true
    try VNImageRequestHandler(cgImage: cg, options: [:]).perform([req])
    let lines = (req.results ?? []).compactMap { obs -> Line? in
        guard let t = obs.topCandidates(1).first else { return nil }
        let b = obs.boundingBox
        return Line(text: t.string, x: b.minX, y: 1 - b.maxY, w: b.width, h: b.height)
    }.sorted { $0.y < $1.y }
    let out = Result(file: path, width: cg.width, height: cg.height, lines: lines)
    print(String(data: try encoder.encode(out), encoding: .utf8)!)
}
