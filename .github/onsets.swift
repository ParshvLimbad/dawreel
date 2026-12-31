// Prints when each beep and each flash of the self-test's reels starts, read with Apple's own player framework.
import AVFoundation
for path in CommandLine.arguments.dropFirst() {
    let asset = AVURLAsset(url: URL(fileURLWithPath: path))
    guard let sound = asset.tracks(withMediaType: .audio).first, let film = asset.tracks(withMediaType: .video).first, let reader = try? AVAssetReader(asset: asset) else { print(path, "unreadable"); continue }
    let a = AVAssetReaderTrackOutput(track: sound, outputSettings: [AVFormatIDKey: kAudioFormatLinearPCM, AVLinearPCMBitDepthKey: 32, AVLinearPCMIsFloatKey: true, AVLinearPCMIsNonInterleaved: false, AVLinearPCMIsBigEndianKey: false])
    let v = AVAssetReaderTrackOutput(track: film, outputSettings: [kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_32BGRA])
    reader.add(a); reader.add(v); reader.startReading()
    var beeps: [Double] = [], flashes: [Double] = [], quiet = 9999.0, lit = true
    while let s = v.copyNextSampleBuffer() {
        guard let p = CMSampleBufferGetImageBuffer(s) else { continue }
        CVPixelBufferLockBaseAddress(p, .readOnly)
        let w = CVPixelBufferGetWidth(p), h = CVPixelBufferGetHeight(p), row = CVPixelBufferGetBytesPerRow(p)
        let b = CVPixelBufferGetBaseAddress(p)!.assumingMemoryBound(to: UInt8.self) + h * 15 / 100 * row + w / 2 * 4
        let on = Int(b[0]) + Int(b[1]) + Int(b[2]) > 380
        if on && !lit { flashes.append(CMSampleBufferGetPresentationTimeStamp(s).seconds) }
        lit = on
        CVPixelBufferUnlockBaseAddress(p, .readOnly)
    }
    while let s = a.copyNextSampleBuffer() {
        guard let block = CMSampleBufferGetDataBuffer(s), let f = CMSampleBufferGetFormatDescription(s)?.audioStreamBasicDescription else { continue }
        var x = [Float](repeating: 0, count: CMBlockBufferGetDataLength(block) / 4)
        CMBlockBufferCopyDataBytes(block, atOffset: 0, dataLength: x.count * 4, destination: &x)
        let start = CMSampleBufferGetOutputPresentationTimeStamp(s).seconds, ch = Int(f.mChannelsPerFrame)
        for i in 0..<(x.count / ch) { if abs(x[i * ch]) > 0.1 { if quiet > f.mSampleRate * 0.2 { beeps.append(start + Double(i) / f.mSampleRate) }; quiet = 0 } else { quiet += 1 } }
    }
    let show = { (l: [Double]) in l.map { String(format: "%.3f", $0) }.joined(separator: " ") }
    print((path as NSString).lastPathComponent, "| beeps", show(beeps), "| flashes", show(flashes))
}
