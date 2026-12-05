import Foundation

struct ClipInfo: Hashable {
    let id: UUID
    let duration: Double
}

/// One shot on the timeline.
struct EditSegment: Hashable {
    let clipID: UUID
    /// Where in the source clip the shot starts (seconds).
    let sourceStart: Double
    /// How much of the source clip is used. Shorter than `timelineDuration` means slow motion.
    let sourceDuration: Double
    let timelineStart: Double
    let timelineDuration: Double

    var timelineEnd: Double { timelineStart + timelineDuration }
    var isSlowMotion: Bool { sourceDuration < timelineDuration - 0.001 }
}

/// A complete, beat-synced edit decision list.
struct EditPlan: Hashable {
    let segments: [EditSegment]
    /// Total length in seconds. Ends on a beat so the video loops cleanly.
    let duration: Double
    /// Where in the song the edit starts (seconds).
    let musicStart: Double
    /// Beat and downbeat times relative to the start of the edit.
    let beatTimes: [Double]
    let downbeatTimes: [Double]
    /// Downbeat where a two-part quote reveals its punchline.
    let revealTime: Double?
}

enum EditPlannerError: Error {
    case noClips
}

/// Turns clips + beats into an edit: cuts land on beats, footage is spread across clips,
/// and the same seed always produces the same edit (so "Remix" just changes the seed).
struct EditPlanner {
    /// Shots shorter than this feel like glitches, so beats closer together get merged.
    var minimumShot: Double = 0.35
    /// Never stretch a clip into slow motion by more than this factor if another clip fits.
    var maxStretch: Double = 2.0

    func makePlan(
        clips: [ClipInfo],
        analysis: BeatAnalysis,
        targetLength: Double,
        pace: CutPace,
        seed: UInt64,
        musicStart: Double? = nil
    ) throws -> EditPlan {
        let usableClips = clips.filter { $0.duration > 0.1 }
        guard !usableClips.isEmpty else { throw EditPlannerError.noClips }

        // 1. Choose the part of the song to use.
        let start = musicStart ?? analysis.bestStart(for: targetLength)
        let available = analysis.duration > 0 ? analysis.duration - start : targetLength
        let length = max(1, min(targetLength, available))

        var localBeats = analysis.beatTimes
            .filter { $0 >= start - 0.001 && $0 <= start + length + 0.001 }
            .map { max(0, $0 - start) }
        if localBeats.first.map({ $0 > 0.05 }) ?? true {
            localBeats.insert(0, at: 0)
        }
        let localDownbeats = analysis.downbeatTimes
            .filter { $0 >= start - 0.001 && $0 <= start + length + 0.001 }
            .map { max(0, $0 - start) }

        // 2. End exactly on a beat (clean loop) if one is close to the target length.
        let lastBeat = localBeats.last { $0 <= length + 1e-6 } ?? length
        let duration = (lastBeat >= length - 1.5 && lastBeat > 1) ? lastBeat : length

        // 3. Cut points. The opening shot is held a little longer so the quote can land.
        let beatsPerCut = pace.beatsPerCut
        let openingHold = max(beatsPerCut, min(beatsPerCut * 2, 4))
        var cuts: [Double] = [0]
        var index = openingHold
        while index < localBeats.count {
            let time = localBeats[index]
            if time >= duration - minimumShot { break }
            if time - cuts[cuts.count - 1] >= minimumShot {
                cuts.append(time)
                index += beatsPerCut
            } else {
                index += 1
            }
        }
        let boundaries = cuts + [duration]

        // 4. Fill each shot with footage.
        var rng = SeededGenerator(seed: seed)
        var queue: [ClipInfo] = []
        var lastClipID: UUID?
        var cursors: [UUID: Double] = [:]

        func nextClip(needing shotLength: Double) -> ClipInfo {
            if queue.isEmpty || (usableClips.count > 1 && queue.allSatisfy { $0.id == lastClipID }) {
                queue.insert(contentsOf: usableClips.shuffled(using: &rng), at: 0)
            }
            let pick = queue.lastIndex { $0.id != lastClipID && $0.duration * maxStretch >= shotLength }
                ?? queue.lastIndex { $0.id != lastClipID }
                ?? queue.count - 1
            return queue.remove(at: pick)
        }

        var segments: [EditSegment] = []
        for i in 0..<(boundaries.count - 1) {
            let shotStart = boundaries[i]
            let shotLength = boundaries[i + 1] - shotStart
            let clip = nextClip(needing: shotLength)
            lastClipID = clip.id

            let usable = max(0.1, clip.duration - 0.05)
            let sourceStart: Double
            let sourceDuration: Double
            if usable >= shotLength {
                var candidate = cursors[clip.id]
                    ?? Double.random(in: 0...((usable - shotLength) * 0.5), using: &rng)
                if candidate + shotLength > usable {
                    candidate = Double.random(in: 0...(usable - shotLength), using: &rng)
                }
                sourceStart = candidate
                sourceDuration = shotLength
                cursors[clip.id] = candidate + shotLength
            } else {
                // Clip is shorter than the shot: stretch it into slow motion.
                sourceStart = 0
                sourceDuration = usable
            }

            segments.append(EditSegment(
                clipID: clip.id,
                sourceStart: sourceStart,
                sourceDuration: sourceDuration,
                timelineStart: shotStart,
                timelineDuration: shotLength
            ))
        }

        // 5. Punchline reveal: the first downbeat after ~35% of the edit (and at least 2s in).
        let revealThreshold = max(2.0, duration * 0.35)
        let revealTime = localDownbeats.first { $0 >= revealThreshold && $0 < duration - 1 }

        return EditPlan(
            segments: segments,
            duration: duration,
            musicStart: start,
            beatTimes: localBeats.filter { $0 <= duration + 1e-6 },
            downbeatTimes: localDownbeats.filter { $0 < duration },
            revealTime: revealTime
        )
    }
}

/// Deterministic random numbers (SplitMix64) so a seed always reproduces the same edit.
struct SeededGenerator: RandomNumberGenerator {
    private var state: UInt64

    init(seed: UInt64) {
        state = seed
    }

    mutating func next() -> UInt64 {
        state &+= 0x9E37_79B9_7F4A_7C15
        var z = state
        z = (z ^ (z >> 30)) &* 0xBF58_476D_1CE4_E5B9
        z = (z ^ (z >> 27)) &* 0x94D0_49BB_1331_11EB
        return z ^ (z >> 31)
    }
}
