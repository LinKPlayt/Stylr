import AVFoundation
import UIKit

/// Builds an AVFoundation composition from an `EditPlan` and exports it as a vertical MP4.
@MainActor
enum VideoComposer {
    static let renderSize = CGSize(width: 1080, height: 1920)
    static let framesPerSecond: Int32 = 30
    private static let timescale: CMTimeScale = 600

    struct Built {
        let composition: AVMutableComposition
        let videoComposition: AVMutableVideoComposition
        let audioMix: AVMutableAudioMix?
        let duration: CMTime
    }

    // MARK: - Build

    static func build(plan: EditPlan, clipURLs: [UUID: URL], soundURL: URL?) async throws -> Built {
        let composition = AVMutableComposition()
        guard let videoTrack = composition.addMutableTrack(
            withMediaType: .video, preferredTrackID: kCMPersistentTrackID_Invalid
        ) else { throw StylrError.compositionFailed }
        let layerInstruction = AVMutableVideoCompositionLayerInstruction(assetTrack: videoTrack)

        var sources: [UUID: SourceTrack] = [:]
        for (index, segment) in plan.segments.enumerated() {
            let source: SourceTrack
            if let cached = sources[segment.clipID] {
                source = cached
            } else {
                guard let url = clipURLs[segment.clipID] else { throw StylrError.compositionFailed }
                source = try await SourceTrack.load(url: url)
                sources[segment.clipID] = source
            }

            // Derive every boundary from the plan so rounding never opens gaps between shots.
            let start = cmTime(segment.timelineStart)
            let end = index + 1 < plan.segments.count
                ? cmTime(plan.segments[index + 1].timelineStart)
                : cmTime(plan.duration)
            let timelineDuration = CMTimeSubtract(end, start)
            guard CMTimeCompare(timelineDuration, .zero) > 0 else { continue }

            var sourceDuration = segment.isSlowMotion ? cmTime(segment.sourceDuration) : timelineDuration
            sourceDuration = CMTimeMinimum(sourceDuration, source.timeRange.duration)
            var sourceStart = CMTimeAdd(source.timeRange.start, cmTime(segment.sourceStart))
            if CMTimeCompare(CMTimeAdd(sourceStart, sourceDuration), source.timeRange.end) > 0 {
                sourceStart = CMTimeSubtract(source.timeRange.end, sourceDuration)
            }

            try videoTrack.insertTimeRange(
                CMTimeRange(start: sourceStart, duration: sourceDuration), of: source.track, at: start
            )
            if CMTimeCompare(sourceDuration, timelineDuration) != 0 {
                videoTrack.scaleTimeRange(
                    CMTimeRange(start: start, duration: sourceDuration), toDuration: timelineDuration
                )
            }
            layerInstruction.setTransform(source.aspectFillTransform(for: renderSize), at: start)
        }

        let duration = videoTrack.timeRange.duration
        guard CMTimeCompare(duration, .zero) > 0 else { throw StylrError.compositionFailed }

        let audioMix = try await addMusic(from: soundURL, startingAt: plan.musicStart, duration: duration, to: composition)

        let instruction = AVMutableVideoCompositionInstruction()
        instruction.timeRange = CMTimeRange(start: .zero, duration: duration)
        instruction.layerInstructions = [layerInstruction]

        let videoComposition = AVMutableVideoComposition()
        videoComposition.renderSize = renderSize
        videoComposition.frameDuration = CMTime(value: 1, timescale: framesPerSecond)
        videoComposition.instructions = [instruction]

        return Built(composition: composition, videoComposition: videoComposition, audioMix: audioMix, duration: duration)
    }

    private static func addMusic(
        from soundURL: URL?, startingAt musicStart: Double, duration: CMTime, to composition: AVMutableComposition
    ) async throws -> AVMutableAudioMix? {
        guard let soundURL else { return nil }
        let asset = AVURLAsset(url: soundURL)
        guard let source = try await asset.loadTracks(withMediaType: .audio).first,
              let track = composition.addMutableTrack(withMediaType: .audio, preferredTrackID: kCMPersistentTrackID_Invalid)
        else { return nil }

        let sourceRange = try await source.load(.timeRange)
        let start = CMTimeAdd(sourceRange.start, cmTime(musicStart))
        let length = CMTimeMinimum(duration, CMTimeSubtract(sourceRange.end, start))
        guard CMTimeCompare(length, .zero) > 0 else { return nil }

        try track.insertTimeRange(CMTimeRange(start: start, duration: length), of: source, at: .zero)

        // Short fade at the end avoids a click when the video loops.
        let parameters = AVMutableAudioMixInputParameters(track: track)
        let fade = CMTimeMinimum(CMTime(seconds: 0.35, preferredTimescale: timescale), length)
        parameters.setVolumeRamp(
            fromStartVolume: 1, toEndVolume: 0,
            timeRange: CMTimeRange(start: CMTimeSubtract(length, fade), duration: fade)
        )
        let mix = AVMutableAudioMix()
        mix.inputParameters = [parameters]
        return mix
    }

    // MARK: - Export

    static func export(
        _ built: Built,
        overlay: QuoteOverlay?,
        animation: TextAnimation,
        pulseTimes: [Double],
        to outputURL: URL,
        progress: @escaping @MainActor (Double) -> Void
    ) async throws {
        guard let videoComposition = built.videoComposition.mutableCopy() as? AVMutableVideoComposition else {
            throw StylrError.compositionFailed
        }
        if let overlay {
            videoComposition.animationTool = makeAnimationTool(
                overlay: overlay, animation: animation, pulseTimes: pulseTimes, duration: built.duration.seconds
            )
        }

        try? FileManager.default.removeItem(at: outputURL)
        guard let session = AVAssetExportSession(asset: built.composition, presetName: AVAssetExportPresetHighestQuality) else {
            throw StylrError.exportFailed(nil)
        }
        session.videoComposition = videoComposition
        session.audioMix = built.audioMix
        session.outputURL = outputURL
        session.outputFileType = .mp4
        session.shouldOptimizeForNetworkUse = true

        let poller = Task { @MainActor in
            while !Task.isCancelled {
                progress(Double(session.progress))
                try? await Task.sleep(nanoseconds: 150_000_000)
            }
        }
        await withCheckedContinuation { (continuation: CheckedContinuation<Void, Never>) in
            session.exportAsynchronously { continuation.resume() }
        }
        poller.cancel()

        guard session.status == .completed else {
            throw StylrError.exportFailed(session.error?.localizedDescription)
        }
        progress(1)
    }

    /// Burns the quote into the video with Core Animation. Note: export layers use a
    /// bottom-left origin, so top-left frames are converted here.
    private static func makeAnimationTool(
        overlay: QuoteOverlay, animation: TextAnimation, pulseTimes: [Double], duration: Double
    ) -> AVVideoCompositionCoreAnimationTool {
        let bounds = CGRect(origin: .zero, size: renderSize)
        let parent = CALayer()
        parent.frame = bounds
        let videoLayer = CALayer()
        videoLayer.frame = bounds
        parent.addSublayer(videoLayer)

        let frame = overlay.frame
        let container = CALayer()
        container.frame = CGRect(x: frame.minX, y: renderSize.height - frame.maxY, width: frame.width, height: frame.height)
        parent.addSublayer(container)

        let setupLayer = imageLayer(overlay.setupImage, pinnedToTopOf: frame.size)
        container.addSublayer(setupLayer)

        if let fullImage = overlay.fullImage {
            setupLayer.add(sampledAnimation("opacity", duration: duration) { overlay.setupOpacity(at: $0) }, forKey: "reveal")
            let fullLayer = imageLayer(fullImage, pinnedToTopOf: frame.size)
            fullLayer.opacity = 0
            fullLayer.add(sampledAnimation("opacity", duration: duration) { overlay.fullOpacity(at: $0) }, forKey: "reveal")
            container.addSublayer(fullLayer)
        }

        if animation != .none {
            container.add(sampledAnimation("transform.scale", duration: duration) {
                TextMotion.scale(at: $0, animation: animation, pulseTimes: pulseTimes)
            }, forKey: "scale")
            container.add(sampledAnimation("opacity", duration: duration) {
                TextMotion.opacity(at: $0, animation: animation)
            }, forKey: "fade")
        }

        return AVVideoCompositionCoreAnimationTool(postProcessingAsVideoLayer: videoLayer, in: parent)
    }

    private static func imageLayer(_ image: UIImage, pinnedToTopOf containerSize: CGSize) -> CALayer {
        let layer = CALayer()
        layer.frame = CGRect(
            x: (containerSize.width - image.size.width) / 2,
            y: containerSize.height - image.size.height,
            width: image.size.width,
            height: image.size.height
        )
        layer.contents = image.cgImage
        layer.contentsGravity = .resize
        return layer
    }

    /// Samples a time function at the video frame rate so export matches the preview exactly.
    private static func sampledAnimation(
        _ keyPath: String, duration: Double, value: (Double) -> Double
    ) -> CAKeyframeAnimation {
        let steps = max(2, Int(duration * Double(framesPerSecond)))
        var values: [NSNumber] = []
        var keyTimes: [NSNumber] = []
        values.reserveCapacity(steps + 1)
        keyTimes.reserveCapacity(steps + 1)
        for step in 0...steps {
            let fraction = Double(step) / Double(steps)
            values.append(NSNumber(value: value(duration * fraction)))
            keyTimes.append(NSNumber(value: fraction))
        }
        let animation = CAKeyframeAnimation(keyPath: keyPath)
        animation.values = values
        animation.keyTimes = keyTimes
        animation.duration = duration
        animation.calculationMode = .linear
        animation.beginTime = AVCoreAnimationBeginTimeAtZero
        animation.isRemovedOnCompletion = false
        animation.fillMode = .both
        return animation
    }

    private static func cmTime(_ seconds: Double) -> CMTime {
        CMTime(seconds: max(0, seconds), preferredTimescale: timescale)
    }
}

/// A source clip's video track plus what's needed to place it on the vertical canvas.
private struct SourceTrack {
    let track: AVAssetTrack
    let naturalSize: CGSize
    let preferredTransform: CGAffineTransform
    let timeRange: CMTimeRange

    static func load(url: URL) async throws -> SourceTrack {
        let asset = AVURLAsset(url: url)
        guard let track = try await asset.loadTracks(withMediaType: .video).first else {
            throw StylrError.noVideoTrack
        }
        let (size, transform, range) = try await track.load(.naturalSize, .preferredTransform, .timeRange)
        return SourceTrack(track: track, naturalSize: size, preferredTransform: transform, timeRange: range)
    }

    /// Rotates the clip upright (phone videos are often stored sideways) and scales it to
    /// fill the 9:16 canvas, cropping the overflow evenly.
    func aspectFillTransform(for renderSize: CGSize) -> CGAffineTransform {
        let oriented = CGRect(origin: .zero, size: naturalSize).applying(preferredTransform)
        let width = abs(oriented.width)
        let height = abs(oriented.height)
        guard width > 0, height > 0 else { return preferredTransform }
        let scale = max(renderSize.width / width, renderSize.height / height)
        return preferredTransform
            .concatenating(CGAffineTransform(translationX: -oriented.minX, y: -oriented.minY))
            .concatenating(CGAffineTransform(scaleX: scale, y: scale))
            .concatenating(CGAffineTransform(
                translationX: (renderSize.width - width * scale) / 2,
                y: (renderSize.height - height * scale) / 2
            ))
    }
}
