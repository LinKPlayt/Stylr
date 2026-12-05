import CoreTransferable
import Foundation
import Photos
import UniformTypeIdentifiers

/// A movie loaded from the Photos picker, copied into the app's temp folder.
struct PickedMovie: Transferable {
    let url: URL

    static var transferRepresentation: some TransferRepresentation {
        FileRepresentation(contentType: .movie) { movie in
            SentTransferredFile(movie.url)
        } importing: { received in
            let destination = FileManager.default.temporaryDirectory
                .appendingPathComponent(UUID().uuidString)
                .appendingPathExtension(received.file.pathExtension.isEmpty ? "mov" : received.file.pathExtension)
            try FileManager.default.copyItem(at: received.file, to: destination)
            return PickedMovie(url: destination)
        }
    }
}

enum PhotoLibrarySaver {
    static func save(videoAt url: URL) async throws {
        let status = await PHPhotoLibrary.requestAuthorization(for: .addOnly)
        guard status == .authorized || status == .limited else { throw StylrError.photoAccessDenied }
        try await PHPhotoLibrary.shared().performChanges {
            PHAssetChangeRequest.creationRequestForAssetFromVideo(atFileURL: url)
        }
    }
}

/// Tap along to a song to set the BPM for edits without music.
struct TapTempo {
    private var taps: [Date] = []

    /// Records a tap and returns the current BPM estimate once there are enough taps.
    mutating func tap(at date: Date = Date()) -> Double? {
        if let last = taps.last, date.timeIntervalSince(last) > 2 {
            taps.removeAll()
        }
        taps.append(date)
        taps = Array(taps.suffix(8))
        guard taps.count >= 3 else { return nil }
        let intervals = zip(taps.dropFirst(), taps).map { $0.timeIntervalSince($1) }
        let average = intervals.reduce(0, +) / Double(intervals.count)
        guard average > 0 else { return nil }
        return min(200, max(60, (60 / average).rounded()))
    }
}
