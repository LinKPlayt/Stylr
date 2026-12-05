import XCTest
@testable import Stylr

final class BeatDetectorTests: XCTestCase {
    private let sampleRate = 11_025.0

    /// Synthesises a click track: short 1 kHz blips every beat.
    private func clickTrack(bpm: Double, duration: Double, firstClick: Double = 0.5) -> (samples: [Float], clicks: [Double]) {
        var samples = [Float](repeating: 0, count: Int(sampleRate * duration))
        var clicks: [Double] = []
        var time = firstClick
        while time < duration - 0.1 {
            clicks.append(time)
            let start = Int(time * sampleRate)
            for i in 0..<Int(0.03 * sampleRate) where start + i < samples.count {
                let envelope = exp(-Double(i) / (0.005 * sampleRate))
                samples[start + i] = Float(sin(2 * Double.pi * 1000 * Double(i) / sampleRate) * envelope)
            }
            time += 60 / bpm
        }
        return (samples, clicks)
    }

    func testDetectsTempoOfClickTracks() {
        for bpm in [100.0, 120.0, 128.0, 150.0] {
            let track = clickTrack(bpm: bpm, duration: 20)
            let analysis = BeatDetector().analyze(samples: track.samples, sampleRate: sampleRate)
            XCTAssertEqual(analysis.bpm, bpm, accuracy: bpm * 0.03, "tempo for \(bpm) BPM")
        }
    }

    func testBeatsLineUpWithClicks() {
        let track = clickTrack(bpm: 120, duration: 20)
        let analysis = BeatDetector().analyze(samples: track.samples, sampleRate: sampleRate)
        XCTAssertGreaterThan(analysis.beatTimes.count, 30)
        for beat in analysis.beatTimes.dropFirst(2).dropLast(2) {
            let nearest = track.clicks.map { abs($0 - beat) }.min() ?? .infinity
            XCTAssertLessThan(nearest, 0.06, "beat at \(beat)s is \(nearest)s from a click")
        }
    }

    func testSilenceFallsBackToGrid() {
        let silence = [Float](repeating: 0, count: Int(sampleRate * 5))
        let analysis = BeatDetector().analyze(samples: silence, sampleRate: sampleRate)
        XCTAssertEqual(analysis.bpm, 120)
        XCTAssertFalse(analysis.beatTimes.isEmpty)
    }

    func testFFTMatchesKnownSpectrum() {
        // A cosine at bin 4 of a 64-point FFT puts all its energy in bins 4 and 60.
        let n = 64
        var real = (0..<n).map { cos(2 * Double.pi * 4 * Double($0) / Double(n)) }
        var imag = [Double](repeating: 0, count: n)
        FFT(size: n).transform(real: &real, imag: &imag)
        XCTAssertEqual(real[4], Double(n) / 2, accuracy: 1e-9)
        XCTAssertEqual(real[60], Double(n) / 2, accuracy: 1e-9)
        XCTAssertEqual(abs(real[5]) + abs(imag[5]), 0, accuracy: 1e-9)
    }

    func testBestStartPrefersLoudSection() {
        // 60s at 120 BPM where seconds 30–45 are loud.
        var analysis = BeatAnalysis.grid(bpm: 120, duration: 60)
        analysis.beatStrengths = analysis.beatTimes.map { (30..<45).contains($0) ? 1.0 : 0.2 }
        XCTAssertEqual(analysis.bestStart(for: 15), 30, accuracy: 0.001)
    }
}
