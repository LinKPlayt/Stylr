import Foundation

/// The rhythmic map of a song: where every beat lands and how energetic each beat is.
struct BeatAnalysis: Hashable, Sendable {
    /// Estimated tempo in beats per minute.
    var bpm: Double
    /// Time of every beat, in seconds from the start of the song.
    var beatTimes: [Double]
    /// Index into `beatTimes` of the first downbeat ("the 1" of a 4/4 bar).
    var downbeatPhase: Int
    /// Loudness around each beat, normalized to 0...1. Used to find the hype part of the song.
    var beatStrengths: [Double]
    /// Length of the analysed audio in seconds.
    var duration: Double

    var downbeatTimes: [Double] {
        guard !beatTimes.isEmpty else { return [] }
        let first = min(max(0, downbeatPhase), beatTimes.count - 1)
        return stride(from: first, to: beatTimes.count, by: 4).map { beatTimes[$0] }
    }

    /// A perfectly even beat grid. Used when there's no song (the user will add a trending
    /// sound inside TikTok/Instagram) or when detection fails.
    static func grid(bpm: Double, duration: Double) -> BeatAnalysis {
        let interval = 60.0 / max(bpm, 1)
        let times = Array(stride(from: 0.0, through: duration, by: interval))
        return BeatAnalysis(
            bpm: bpm,
            beatTimes: times,
            downbeatPhase: 0,
            beatStrengths: Array(repeating: 1, count: times.count),
            duration: duration
        )
    }

    /// Picks where in the song the edit should start: the downbeat whose following `length`
    /// seconds are the most energetic (usually the chorus / drop).
    func bestStart(for length: Double) -> Double {
        let downbeats = downbeatTimes
        var best = (start: downbeats.first ?? 0, score: -Double.infinity)
        for index in stride(from: max(0, downbeatPhase), to: beatTimes.count, by: 4) {
            let start = beatTimes[index]
            guard start + length <= duration + 0.01 else { break }
            var sum = 0.0
            var count = 0
            var j = index
            while j < beatTimes.count, beatTimes[j] < start + length {
                sum += j < beatStrengths.count ? beatStrengths[j] : 1
                count += 1
                j += 1
            }
            let score = count > 0 ? sum / Double(count) : 0
            if score > best.score + 1e-9 {
                best = (start, score)
            }
        }
        return best.start
    }
}
