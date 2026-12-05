import AVFoundation
import UIKit

/// A video the user imported.
struct VideoClip: Identifiable {
    let id: UUID
    let url: URL
    let duration: Double
    let thumbnail: UIImage?

    static func makeThumbnail(for asset: AVAsset) async -> UIImage? {
        let generator = AVAssetImageGenerator(asset: asset)
        generator.appliesPreferredTrackTransform = true
        generator.maximumSize = CGSize(width: 320, height: 320)
        do {
            let (image, _) = try await generator.image(at: CMTime(seconds: 0.3, preferredTimescale: 600))
            return UIImage(cgImage: image)
        } catch {
            return nil
        }
    }
}

/// The music the edit is cut to.
struct SoundTrack: Hashable {
    let url: URL
    let title: String
}

enum StylrError: LocalizedError {
    case noClips
    case noVideoTrack
    case noAudioTrack
    case audioDecodeFailed
    case compositionFailed
    case exportFailed(String?)
    case photoAccessDenied

    var errorDescription: String? {
        switch self {
        case .noClips: "Add at least one video first."
        case .noVideoTrack: "One of your clips doesn't contain any video."
        case .noAudioTrack: "That file doesn't have any sound in it."
        case .audioDecodeFailed: "Couldn't read that sound. Try an MP3, M4A or WAV file."
        case .compositionFailed: "Couldn't put your edit together. Try removing a clip and remixing."
        case .exportFailed(let reason): "Export failed. \(reason ?? "Please try again.")"
        case .photoAccessDenied: "stylr needs permission to save to Photos. You can turn it on in Settings."
        }
    }
}
