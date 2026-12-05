import Foundation

/// On-device beat tracker.
///
/// 1. Spectral-flux onset envelope (how much "new sound" starts in each ~23ms frame).
/// 2. Tempo from the autocorrelation of that envelope, biased towards ~120 BPM.
/// 3. Beat positions via dynamic programming (Ellis, 2007): pick onsets that are both strong
///    and evenly spaced at the detected tempo.
/// 4. Downbeat phase from low-frequency (kick drum) onsets, and per-beat loudness.
struct BeatDetector {
    var frameSize = 512
    var hopSize = 256
    var minBPM = 60.0
    var maxBPM = 200.0
    var preferredBPM = 120.0
    /// How strongly beats are forced to stay evenly spaced.
    var tightness = 100.0

    struct Features {
        var onset: [Double]
        var lowOnset: [Double]
        var rms: [Double]
    }

    func analyze(samples: [Float], sampleRate: Double) -> BeatAnalysis {
        let duration = Double(samples.count) / sampleRate
        let fps = sampleRate / Double(hopSize)
        let features = computeFeatures(samples: samples, sampleRate: sampleRate)

        guard features.onset.count > Int(fps * 2),
              let period = estimatePeriod(onset: features.onset, fps: fps) else {
            return .grid(bpm: preferredBPM, duration: duration)
        }

        let beatFrames = trackBeats(onset: features.onset, period: period)
        guard beatFrames.count >= 2 else { return .grid(bpm: preferredBPM, duration: duration) }

        // A frame's onset is centred in its analysis window.
        let frameCenter = Double(frameSize) / 2
        let beatTimes = beatFrames.map { (Double($0 * hopSize) + frameCenter) / sampleRate }

        return BeatAnalysis(
            bpm: 60 * fps / period,
            beatTimes: beatTimes,
            downbeatPhase: downbeatPhase(beatFrames: beatFrames, lowOnset: features.lowOnset),
            beatStrengths: beatStrengths(beatFrames: beatFrames, rms: features.rms, period: period),
            duration: duration
        )
    }

    // MARK: - Onset envelope

    func computeFeatures(samples: [Float], sampleRate: Double) -> Features {
        let n = frameSize
        guard samples.count >= n else { return Features(onset: [], lowOnset: [], rms: []) }

        let frameCount = 1 + (samples.count - n) / hopSize
        let bins = n / 2
        let lowBinLimit = max(2, min(bins, Int(250 * Double(n) / sampleRate)))
        let window = (0..<n).map { 0.5 - 0.5 * cos(2 * Double.pi * Double($0) / Double(n)) }
        let fft = FFT(size: n)

        var real = [Double](repeating: 0, count: n)
        var imag = [Double](repeating: 0, count: n)
        var previous = [Double](repeating: 0, count: bins)
        var flux = [Double](repeating: 0, count: frameCount)
        var lowFlux = [Double](repeating: 0, count: frameCount)
        var rms = [Double](repeating: 0, count: frameCount)

        for frame in 0..<frameCount {
            let offset = frame * hopSize
            var energy = 0.0
            for i in 0..<n {
                let sample = Double(samples[offset + i])
                energy += sample * sample
                real[i] = sample * window[i]
                imag[i] = 0
            }
            rms[frame] = (energy / Double(n)).squareRoot()

            fft.transform(real: &real, imag: &imag)

            var total = 0.0
            var low = 0.0
            for k in 1..<bins {
                let magnitude = log1p(10 * (real[k] * real[k] + imag[k] * imag[k]).squareRoot())
                let rise = magnitude - previous[k]
                if rise > 0 {
                    total += rise
                    if k < lowBinLimit { low += rise }
                }
                previous[k] = magnitude
            }
            if frame > 0 {
                flux[frame] = total
                lowFlux[frame] = low
            }
        }

        return Features(onset: normalize(detrend(flux)), lowOnset: normalize(detrend(lowFlux)), rms: rms)
    }

    /// Removes the slowly varying part of the envelope so only sharp onsets remain.
    private func detrend(_ x: [Double], radius: Int = 8) -> [Double] {
        guard !x.isEmpty else { return x }
        var prefix = [Double](repeating: 0, count: x.count + 1)
        for i in 0..<x.count { prefix[i + 1] = prefix[i] + x[i] }
        return (0..<x.count).map { i in
            let lo = max(0, i - radius)
            let hi = min(x.count, i + radius + 1)
            let mean = (prefix[hi] - prefix[lo]) / Double(hi - lo)
            return max(0, x[i] - mean)
        }
    }

    private func normalize(_ x: [Double]) -> [Double] {
        guard !x.isEmpty else { return x }
        let mean = x.reduce(0, +) / Double(x.count)
        let variance = x.reduce(0) { $0 + ($1 - mean) * ($1 - mean) } / Double(x.count)
        let deviation = variance.squareRoot()
        guard deviation > 1e-9 else { return x.map { _ in 0 } }
        return x.map { $0 / deviation }
    }

    // MARK: - Tempo

    /// Returns the beat period in frames (fractional).
    func estimatePeriod(onset: [Double], fps: Double) -> Double? {
        let minLag = max(2, Int((60 * fps / maxBPM).rounded(.down)))
        let maxLag = min(onset.count - 2, Int((60 * fps / minBPM).rounded(.up)))
        guard maxLag > minLag + 2 else { return nil }

        var scores = [Double](repeating: 0, count: maxLag + 2)
        for lag in (minLag - 1)...(maxLag + 1) {
            var sum = 0.0
            for t in 0..<(onset.count - lag) {
                sum += onset[t] * onset[t + lag]
            }
            let autocorrelation = sum / Double(onset.count - lag)
            let octaves = log2((60 * fps / Double(lag)) / preferredBPM)
            scores[lag] = autocorrelation * exp(-0.5 * octaves * octaves)
        }

        var bestLag = minLag
        for lag in minLag...maxLag where scores[lag] > scores[bestLag] {
            bestLag = lag
        }
        guard scores[bestLag] > 0 else { return nil }

        // Parabolic interpolation around the peak for sub-frame precision.
        let a = scores[bestLag - 1], b = scores[bestLag], c = scores[bestLag + 1]
        let denominator = a - 2 * b + c
        let shift = abs(denominator) > 1e-12 ? 0.5 * (a - c) / denominator : 0
        return Double(bestLag) + max(-0.5, min(0.5, shift))
    }

    // MARK: - Beat tracking

    /// Dynamic-programming beat tracker. Returns beat positions as frame indices.
    func trackBeats(onset: [Double], period: Double) -> [Int] {
        let count = onset.count
        guard count > 0 else { return [] }

        let minGap = max(1, Int((period / 2).rounded()))
        let maxGap = max(minGap + 1, Int((period * 2).rounded()))
        let penalty: [Double] = (0...maxGap).map { gap in
            guard gap > 0 else { return .infinity }
            let ratio = log(Double(gap) / period)
            return tightness * ratio * ratio
        }

        var score = [Double](repeating: 0, count: count)
        var backlink = [Int](repeating: -1, count: count)

        for t in 0..<count {
            var best = -Double.infinity
            var bestIndex = -1
            let lo = max(0, t - maxGap)
            let hi = t - minGap
            if hi >= lo {
                for previous in lo...hi {
                    let candidate = score[previous] - penalty[t - previous]
                    if candidate > best {
                        best = candidate
                        bestIndex = previous
                    }
                }
            }
            score[t] = onset[t] + (bestIndex >= 0 ? best : 0)
            backlink[t] = bestIndex
        }

        // Start from the best-scoring frame within the last beat period and walk backwards.
        let tailStart = max(0, count - Int(period.rounded()) - 1)
        var end = tailStart
        for t in tailStart..<count where score[t] > score[end] {
            end = t
        }

        var beats: [Int] = []
        var t = end
        while t >= 0 {
            beats.append(t)
            t = backlink[t]
        }
        return beats.reversed()
    }

    /// Which of every 4 beats is "the 1": the phase with the strongest kick-drum onsets.
    func downbeatPhase(beatFrames: [Int], lowOnset: [Double]) -> Int {
        guard beatFrames.count >= 8 else { return 0 }
        var sums = [Double](repeating: 0, count: 4)
        for (index, frame) in beatFrames.enumerated() {
            var value = 0.0
            for delta in -2...2 {
                let k = frame + delta
                if k >= 0 && k < lowOnset.count { value = max(value, lowOnset[k]) }
            }
            sums[index % 4] += value
        }
        return sums.indices.max { sums[$0] < sums[$1] } ?? 0
    }

    /// Mean loudness from each beat to the next, normalized so the loudest beat is 1.
    func beatStrengths(beatFrames: [Int], rms: [Double], period: Double) -> [Double] {
        var values: [Double] = []
        values.reserveCapacity(beatFrames.count)
        for (index, frame) in beatFrames.enumerated() {
            let next = index + 1 < beatFrames.count ? beatFrames[index + 1] : frame + Int(period)
            let lo = min(max(0, frame), rms.count)
            let hi = min(max(lo + 1, next), rms.count)
            guard hi > lo else {
                values.append(0)
                continue
            }
            values.append(rms[lo..<hi].reduce(0, +) / Double(hi - lo))
        }
        let peak = values.max() ?? 0
        return peak > 0 ? values.map { $0 / peak } : values
    }
}
