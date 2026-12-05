import Foundation

/// The built-in quote collection (Resources/Quotes.json).
struct QuoteLibrary {
    let quotes: [Quote]

    static let shared = QuoteLibrary.loadBundled()

    static func loadBundled(bundle: Bundle = .main) -> QuoteLibrary {
        guard let url = bundle.url(forResource: "Quotes", withExtension: "json"),
              let data = try? Data(contentsOf: url),
              let quotes = try? JSONDecoder().decode([Quote].self, from: data)
        else { return QuoteLibrary(quotes: []) }
        return QuoteLibrary(quotes: quotes)
    }

    func quotes(in category: QuoteCategory?) -> [Quote] {
        guard let category else { return quotes }
        return quotes.filter { $0.category == category }
    }

    func random(in category: QuoteCategory?) -> Quote? {
        quotes(in: category).randomElement()
    }
}
