import Foundation

enum QuoteCategory: String, Codable, CaseIterable, Identifiable {
    case relatable, funny, motivation, love, work, gym, custom

    var id: String { rawValue }

    var label: String {
        switch self {
        case .relatable: "Relatable"
        case .funny: "Funny"
        case .motivation: "Motivation"
        case .love: "Love"
        case .work: "Work"
        case .gym: "Gym"
        case .custom: "Mine"
        }
    }

    /// Categories shown as filters in the quote picker.
    static var browsable: [QuoteCategory] { allCases.filter { $0 != .custom } }
}

/// A quote shown over the video. An optional `punchline` is revealed on a downbeat partway
/// through the edit (a "setup → punchline on the drop" format).
struct Quote: Identifiable, Codable, Hashable {
    var id: String
    var text: String
    var punchline: String?
    var category: QuoteCategory

    static func custom(text: String, punchline: String?) -> Quote {
        let trimmed = punchline?.trimmingCharacters(in: .whitespacesAndNewlines)
        return Quote(
            id: UUID().uuidString,
            text: text.trimmingCharacters(in: .whitespacesAndNewlines),
            punchline: (trimmed?.isEmpty ?? true) ? nil : trimmed,
            category: .custom
        )
    }
}
