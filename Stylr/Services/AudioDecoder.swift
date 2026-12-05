import AVFoundation

/// Decodes the audio of any media file (song or video) into mono float samples.
enum AudioDecoder {
    /// Beat tracking doesn't need full fidelity; 11 kHz keeps analysis fast.
    static let sampleRate: Double = 11_025

    static func loadMonoSamples(from url: URL, maxDuration: Double = 300) async throws -> [Float] {
        let asset = AVURLAsset(url: url)
        guard let track = try await asset.loadTracks(withMediaType: .audio).first else {
            throw StylrError.noAudioTrack
        }
        let assetDuration = try await asset.load(.duration)

        let reader = try AVAssetReader(asset: asset)
        reader.timeRange = CMTimeRange(
            start: .zero,
            duration: CMTimeMinimum(assetDuration, CMTime(seconds: maxDuration, preferredTimescale: 600))
        )

        let settings: [String: Any] = [
            AVFormatIDKey: kAudioFormatLinearPCM,
            AVLinearPCMBitDepthKey: 32,
            AVLinearPCMIsFloatKey: true,
            AVLinearPCMIsBigEndianKey: false,
            AVLinearPCMIsNonInterleaved: false,
            AVNumberOfChannelsKey: 1,
            AVSampleRateKey: sampleRate,
        ]
        let output = AVAssetReaderTrackOutput(track: track, outputSettings: settings)
        output.alwaysCopiesSampleData = false
        guard reader.canAdd(output) else { throw StylrError.audioDecodeFailed }
        reader.add(output)
        guard reader.startReading() else { throw reader.error ?? StylrError.audioDecodeFailed }

        var samples: [Float] = []
        samples.reserveCapacity(Int(sampleRate * min(maxDuration, assetDuration.seconds.isFinite ? assetDuration.seconds : maxDuration)))

        while let buffer = output.copyNextSampleBuffer() {
            if let block = CMSampleBufferGetDataBuffer(buffer) {
                let count = CMBlockBufferGetDataLength(block) / MemoryLayout<Float>.size
                if count > 0 {
                    var chunk = [Float](repeating: 0, count: count)
                    let status = chunk.withUnsafeMutableBytes { raw -> OSStatus in
                        guard let base = raw.baseAddress else { return kCMBlockBufferBadCustomBlockSourceErr }
                        return CMBlockBufferCopyDataBytes(
                            block, atOffset: 0, dataLength: count * MemoryLayout<Float>.size, destination: base
                        )
                    }
                    if status == kCMBlockBufferNoErr {
                        samples.append(contentsOf: chunk)
                    }
                }
            }
            CMSampleBufferInvalidate(buffer)
        }

        if reader.status == .failed {
            throw reader.error ?? StylrError.audioDecodeFailed
        }
        return samples
    }
}
