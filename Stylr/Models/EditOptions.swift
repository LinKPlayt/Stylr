import UIKit

/// Something that can be shown in a picker with a human readable label.
protocol LabeledOption: CaseIterable, Identifiable, Hashable {
    var label: String { get }
}

/// Target length of an edit. stylr focuses on short-form 15–45s videos.
enum EditLength: Int, LabeledOption, Codable {
    case fifteen = 15
    case thirty = 30
    case fortyFive = 45

    var id: Int { rawValue }
    var seconds: Double { Double(rawValue) }
    var label: String { "\(rawValue)s" }
}

/// How often the background footage cuts, measured in beats.
enum CutPace: String, LabeledOption, Codable {
    case chill, steady, hype

    var id: String { rawValue }
    var label: String {
        switch self {
        case .chill: "Chill"
        case .steady: "Steady"
        case .hype: "Hype"
        }
    }

    /// Number of beats each shot is held for.
    var beatsPerCut: Int {
        switch self {
        case .chill: 4
        case .steady: 2
        case .hype: 1
        }
    }
}

// MARK: - Text styling

struct TextStyle: Hashable, Codable {
    var look: TextLook = .outline
    var font: QuoteFont = .heavy
    var position: TextPosition = .center
    var animation: TextAnimation = .pulse
}

enum TextLook: String, LabeledOption, Codable {
    case outline, shadow, boxed

    var id: String { rawValue }
    var label: String {
        switch self {
        case .outline: "Outline"
        case .shadow: "Shadow"
        case .boxed: "Boxed"
        }
    }
}

enum QuoteFont: String, LabeledOption, Codable {
    case heavy, rounded, serif, typewriter

    var id: String { rawValue }
    var label: String {
        switch self {
        case .heavy: "Bold"
        case .rounded: "Rounded"
        case .serif: "Serif"
        case .typewriter: "Typewriter"
        }
    }

    func uiFont(size: CGFloat) -> UIFont {
        switch self {
        case .heavy:
            return .systemFont(ofSize: size, weight: .heavy)
        case .rounded:
            let base = UIFont.systemFont(ofSize: size, weight: .bold)
            guard let descriptor = base.fontDescriptor.withDesign(.rounded) else { return base }
            return UIFont(descriptor: descriptor, size: size)
        case .serif:
            return UIFont(name: "Georgia-BoldItalic", size: size) ?? .italicSystemFont(ofSize: size)
        case .typewriter:
            return UIFont(name: "AmericanTypewriter-Semibold", size: size)
                ?? .monospacedSystemFont(ofSize: size, weight: .semibold)
        }
    }
}

/// Where the quote sits. Positions avoid the areas TikTok/Reels cover with their own UI
/// (top bar, right-side buttons, bottom caption).
enum TextPosition: String, LabeledOption, Codable {
    case top, center, lower

    var id: String { rawValue }
    var label: String {
        switch self {
        case .top: "Top"
        case .center: "Center"
        case .lower: "Lower"
        }
    }

    /// Vertical center of the text block as a fraction of the canvas height.
    var anchorY: CGFloat {
        switch self {
        case .top: 0.24
        case .center: 0.46
        case .lower: 0.64
        }
    }
}

enum TextAnimation: String, LabeledOption, Codable {
    case none, pulse, popIn

    var id: String { rawValue }
    var label: String {
        switch self {
        case .none: "Static"
        case .pulse: "Beat pulse"
        case .popIn: "Pop in"
        }
    }
}
