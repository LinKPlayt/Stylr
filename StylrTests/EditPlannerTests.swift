import XCTest
@testable import Stylr

final class EditPlannerTests: XCTestCase {
    private let clips = [
        ClipInfo(id: UUID(), duration: 8),
        ClipInfo(id: UUID(), duration: 5),
        ClipInfo(id: UUID(), duration: 12),
    ]

    private func makePlan(
        length: Double = 15, pace: CutPace = .steady, seed: UInt64 = 42, clips: [ClipInfo]? = nil
    ) throws -> EditPlan {
        try EditPlanner().makePlan(
            clips: clips ?? self.clips,
            analysis: .grid(bpm: 120, duration: 60),
            targetLength: length,
            pace: pace,
            seed: seed
        )
    }

    func testSegmentsAreContiguousAndFillTheEdit() throws {
        for length in EditLength.allCases {
            let plan = try makePlan(length: length.seconds)
            XCTAssertEqual(plan.segments.first?.timelineStart, 0)
            for (a, b) in zip(plan.segments, plan.segments.dropFirst()) {
                XCTAssertEqual(a.timelineEnd, b.timelineStart, accuracy: 1e-9)
            }
            XCTAssertEqual(plan.segments.last?.timelineEnd ?? 0, plan.duration, accuracy: 1e-9)
            XCTAssertEqual(plan.duration, length.seconds, accuracy: 0.001)
        }
    }

    func testEveryCutLandsOnABeat() throws {
        for pace in CutPace.allCases {
            let plan = try makePlan(pace: pace)
            for segment in plan.segments.dropFirst() {
                let nearest = plan.beatTimes.map { abs($0 - segment.timelineStart) }.min() ?? .infinity
                XCTAssertLessThan(nearest, 1e-6, "\(pace) cut at \(segment.timelineStart)")
            }
        }
    }

    func testFasterPaceMeansMoreCuts() throws {
        let chill = try makePlan(pace: .chill).segments.count
        let steady = try makePlan(pace: .steady).segments.count
        let hype = try makePlan(pace: .hype).segments.count
        XCTAssertLessThan(chill, steady)
        XCTAssertLessThan(steady, hype)
    }

    func testSourceRangesStayInsideClips() throws {
        let durations = Dictionary(uniqueKeysWithValues: clips.map { ($0.id, $0.duration) })
        for seed in 0..<20 as Range<UInt64> {
            for segment in try makePlan(length: 45, pace: .hype, seed: seed).segments {
                XCTAssertGreaterThanOrEqual(segment.sourceStart, 0)
                XCTAssertLessThanOrEqual(segment.sourceStart + segment.sourceDuration, durations[segment.clipID]! + 1e-9)
            }
        }
    }

    func testNoClipPlaysTwiceInARow() throws {
        let segments = try makePlan(length: 45, pace: .hype).segments
        for (a, b) in zip(segments, segments.dropFirst()) {
            XCTAssertNotEqual(a.clipID, b.clipID)
        }
    }

    func testSameSeedIsDeterministic() throws {
        XCTAssertEqual(try makePlan(seed: 7), try makePlan(seed: 7))
    }

    func testShortClipsBecomeSlowMotion() throws {
        let short = [ClipInfo(id: UUID(), duration: 1.2)]
        let plan = try makePlan(pace: .chill, clips: short)
        XCTAssertTrue(plan.segments.contains { $0.isSlowMotion })
        for segment in plan.segments {
            XCTAssertLessThanOrEqual(segment.sourceDuration, 1.2)
        }
    }

    func testRevealLandsOnADownbeat() throws {
        let plan = try makePlan(length: 15)
        let reveal = try XCTUnwrap(plan.revealTime)
        XCTAssertTrue(plan.downbeatTimes.contains { abs($0 - reveal) < 1e-9 })
        XCTAssertGreaterThanOrEqual(reveal, 2)
    }

    func testNoClipsThrows() {
        XCTAssertThrowsError(try makePlan(clips: []))
    }
}
