import AVFoundation
import Observation
import PhotosUI
import SwiftUI

/// All state for the edit currently being made, and the actions that change it.
@MainActor
@Observable
final class EditorModel {
    // Inputs
    var clips: [VideoClip] = []
    var sound: SoundTrack?
    var analysis: BeatAnalysis?
    /// Tempo used when there is no song (the sound gets added later in TikTok/IG).
    var manualBPM: Double = 120
    var quote: Quote?

    // Settings
    var style = TextStyle()
    var length: EditLength = .fifteen
    var pace: CutPace = .steady
    var seed: UInt64 = .random(in: 0...UInt64.max)

    // Output
    private(set) var plan: EditPlan?
    private(set) var overlay: QuoteOverlay?
    @ObservationIgnored private var built: VideoComposer.Built?
    let preview = PreviewPlayer()

    // Status
    private(set) var isImportingClips = false
    private(set) var isAnalyzing = false
    private(set) var isBuilding = false
    var errorMessage: String?

    // MARK: - Derived

    /// Changes to any of these require re-planning and rebuilding the video.
    struct BuildKey: Hashable {
        var clipIDs: [UUID]
        var soundURL: URL?
        var bpm: Double?
        var manualBPM: Double
        var length: EditLength
        var pace: CutPace
        var seed: UInt64
    }

    var buildKey: BuildKey {
        BuildKey(
            clipIDs: clips.map(\.id), soundURL: sound?.url, bpm: analysis?.bpm,
            manualBPM: manualBPM, length: length, pace: pace, seed: seed
        )
    }

    /// Changes to any of these only require re-rendering the text.
    struct OverlayKey: Hashable {
        var quote: Quote?
        var style: TextStyle
        var revealTime: Double?
    }

    var overlayKey: OverlayKey {
        OverlayKey(quote: quote, style: style, revealTime: plan?.revealTime)
    }

    var effectiveAnalysis: BeatAnalysis {
        if sound != nil, let analysis { return analysis }
        return .grid(bpm: manualBPM, duration: length.seconds + 2)
    }

    /// Moments the text pulses: every downbeat, plus the punchline reveal.
    var pulseTimes: [Double] {
        var times = plan?.downbeatTimes ?? []
        if let reveal = overlay?.revealTime { times.append(reveal) }
        return times.sorted()
    }

    // MARK: - Lifecycle

    func startNewEdit() {
        preview.pause()
        clips = []
        sound = nil
        analysis = nil
        quote = nil
        plan = nil
        overlay = nil
        built = nil
        seed = .random(in: 0...UInt64.max)
    }

    // MARK: - Clips

    func importClips(_ items: [PhotosPickerItem]) async {
        isImportingClips = true
        defer { isImportingClips = false }
        for item in items {
            do {
                guard let movie = try await item.loadTransferable(type: PickedMovie.self) else { continue }
                let asset = AVURLAsset(url: movie.url)
                let duration = try await asset.load(.duration).seconds
                guard duration.isFinite, duration >= 0.3 else { continue }
                let thumbnail = await VideoClip.makeThumbnail(for: asset)
                clips.append(VideoClip(id: UUID(), url: movie.url, duration: duration, thumbnail: thumbnail))
            } catch {
                errorMessage = "Couldn't import one of your videos. \(error.localizedDescription)"
            }
        }
    }

    func removeClip(_ clip: VideoClip) {
        clips.removeAll { $0.id == clip.id }
    }

    // MARK: - Sound

    func importSong(from url: URL) async {
        let accessing = url.startAccessingSecurityScopedResource()
        let destination = FileManager.default.temporaryDirectory
            .appendingPathComponent(UUID().uuidString)
            .appendingPathExtension(url.pathExtension)
        do {
            try FileManager.default.copyItem(at: url, to: destination)
        } catch {
            if accessing { url.stopAccessingSecurityScopedResource() }
            errorMessage = StylrError.audioDecodeFailed.localizedDescription
            return
        }
        if accessing { url.stopAccessingSecurityScopedResource() }
        await analyzeSound(url: destination, title: url.deletingPathExtension().lastPathComponent)
    }

    func useSound(fromVideo item: PhotosPickerItem) async {
        do {
            guard let movie = try await item.loadTransferable(type: PickedMovie.self) else { return }
            await analyzeSound(url: movie.url, title: "Sound from video")
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    func useNoSound() {
        sound = nil
        analysis = nil
    }

    private func analyzeSound(url: URL, title: String) async {
        isAnalyzing = true
        defer { isAnalyzing = false }
        do {
            let result = try await Task.detached(priority: .userInitiated) { () async throws -> BeatAnalysis in
                let samples = try await AudioDecoder.loadMonoSamples(from: url)
                guard !samples.isEmpty else { throw StylrError.noAudioTrack }
                return BeatDetector().analyze(samples: samples, sampleRate: AudioDecoder.sampleRate)
            }.value
            sound = SoundTrack(url: url, title: title)
            analysis = result
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    // MARK: - Building & export

    func remix() {
        seed = .random(in: 0...UInt64.max)
    }

    func rebuild() async {
        guard !clips.isEmpty else { return }
        isBuilding = true
        defer { isBuilding = false }
        do {
            let plan = try EditPlanner().makePlan(
                clips: clips.map { ClipInfo(id: $0.id, duration: $0.duration) },
                analysis: effectiveAnalysis,
                targetLength: length.seconds,
                pace: pace,
                seed: seed
            )
            let urls = Dictionary(uniqueKeysWithValues: clips.map { ($0.id, $0.url) })
            let built = try await VideoComposer.build(plan: plan, clipURLs: urls, soundURL: sound?.url)
            try Task.checkCancellation()
            self.plan = plan
            self.built = built
            preview.load(built)
        } catch is CancellationError {
            // A newer rebuild replaced this one.
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    func refreshOverlay() {
        guard let quote, !quote.text.isEmpty else {
            overlay = nil
            return
        }
        overlay = QuoteOverlay(quote: quote, style: style, canvas: VideoComposer.renderSize, revealTime: plan?.revealTime)
    }

    func exportVideo(progress: @escaping @MainActor (Double) -> Void) async throws -> URL {
        guard let built else { throw StylrError.compositionFailed }
        preview.pause()
        let url = FileManager.default.temporaryDirectory
            .appendingPathComponent("stylr-\(UUID().uuidString.prefix(8))")
            .appendingPathExtension("mp4")
        try await VideoComposer.export(
            built, overlay: overlay, animation: style.animation, pulseTimes: pulseTimes, to: url, progress: progress
        )
        return url
    }
}
