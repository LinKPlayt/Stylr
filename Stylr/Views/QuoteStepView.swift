import SwiftUI

struct QuoteStepView: View {
    @Environment(EditorModel.self) private var model
    var onNext: () -> Void

    @State private var category: QuoteCategory?
    @State private var customText = ""
    @State private var customPunchline = ""
    @FocusState private var isWriting: Bool

    private let library = QuoteLibrary.shared

    var body: some View {
        VStack(spacing: 0) {
            ScrollView {
                VStack(alignment: .leading, spacing: 18) {
                    StepHeader(
                        step: 3,
                        title: "Say something",
                        subtitle: "Pick a relatable line or write your own. Add a punchline and it drops on the beat."
                    )
                    writeYourOwn
                    categoryChips
                    LazyVStack(spacing: 10) {
                        ForEach(library.quotes(in: category)) { quote in
                            QuoteCard(quote: quote, isSelected: model.quote?.id == quote.id)
                                .onTapGesture { model.quote = quote }
                        }
                    }
                }
                .padding()
            }
            .scrollDismissesKeyboard(.interactively)

            Button("Next: preview your edit", action: onNext)
                .buttonStyle(PrimaryButtonStyle())
                .disabled(model.quote == nil)
                .padding()
        }
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                Button {
                    model.quote = library.random(in: category)
                } label: {
                    Label("Surprise me", systemImage: "dice.fill")
                }
            }
        }
    }

    private var writeYourOwn: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text("Write your own").font(.headline)
            TextField("me when…", text: $customText, axis: .vertical)
                .lineLimit(1...4)
                .focused($isWriting)
            Divider()
            TextField("Punchline (optional, appears on the drop)", text: $customPunchline, axis: .vertical)
                .lineLimit(1...3)
                .focused($isWriting)
            Button("Use my quote") {
                model.quote = Quote.custom(text: customText, punchline: customPunchline)
                isWriting = false
            }
            .font(.subheadline.weight(.semibold))
            .disabled(customText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
        }
        .padding(16)
        .background(Theme.card, in: RoundedRectangle(cornerRadius: 16))
        .overlay(
            RoundedRectangle(cornerRadius: 16)
                .strokeBorder(model.quote?.category == .custom ? Theme.accent : .clear, lineWidth: 2)
        )
    }

    private var categoryChips: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 8) {
                Chip(title: "All", isSelected: category == nil) { category = nil }
                ForEach(QuoteCategory.browsable) { item in
                    Chip(title: item.label, isSelected: category == item) { category = item }
                }
            }
        }
    }
}

private struct QuoteCard: View {
    let quote: Quote
    let isSelected: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(quote.text).font(.body.weight(.semibold))
            if let punchline = quote.punchline {
                Text(punchline)
                    .font(.body.weight(.semibold))
                    .foregroundStyle(Theme.accent)
            }
            Text(quote.category.label.uppercased())
                .font(.caption2.weight(.bold))
                .tracking(1)
                .foregroundStyle(.secondary)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(16)
        .background(Theme.card, in: RoundedRectangle(cornerRadius: 16))
        .overlay(
            RoundedRectangle(cornerRadius: 16)
                .strokeBorder(isSelected ? Theme.accent : .clear, lineWidth: 2)
        )
        .contentShape(Rectangle())
    }
}
