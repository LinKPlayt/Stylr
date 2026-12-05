import SwiftUI

struct ExportView: View {
    @Environment(EditorModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    /// Called when the user wants to start over from the home screen.
    var onDone: () -> Void

    @State private var progress = 0.0
    @State private var resultURL: URL?
    @State private var failure: String?
    @State private var isSaving = false
    @State private var saved = false
    @State private var saveError: String?

    var body: some View {
        VStack(spacing: 20) {
            if let resultURL {
                Image(systemName: "checkmark.seal.fill")
                    .font(.system(size: 52))
                    .foregroundStyle(Theme.gradient)
                Text("Your edit is ready").font(.title2.weight(.bold))
                Text("Tip: post it with a trending sound or keep stylr's beat, and use the quote as your caption hook.")
                    .font(.footnote)
                    .foregroundStyle(.secondary)
                    .multilineTextAlignment(.center)

                Button {
                    Task { await save(resultURL) }
                } label: {
                    Label(saved ? "Saved to Photos" : "Save to Photos", systemImage: saved ? "checkmark" : "arrow.down.to.line")
                }
                .buttonStyle(PrimaryButtonStyle())
                .disabled(isSaving || saved)

                if let saveError {
                    Text(saveError).font(.footnote).foregroundStyle(.yellow).multilineTextAlignment(.center)
                }

                HStack {
                    ShareLink(item: resultURL) {
                        Label("Share", systemImage: "square.and.arrow.up")
                    }
                    Spacer()
                    Button("Keep editing") { dismiss() }
                    Spacer()
                    Button("New edit", action: onDone)
                }
                .font(.subheadline.weight(.semibold))
            } else if let failure {
                Image(systemName: "exclamationmark.triangle.fill")
                    .font(.system(size: 44))
                    .foregroundStyle(.yellow)
                Text(failure).multilineTextAlignment(.center)
                Button("Back to editor") { dismiss() }
            } else {
                Text("Rendering your edit…").font(.title3.weight(.bold))
                ProgressView(value: progress)
                    .tint(Theme.accent)
                Text("\(Int(progress * 100))%")
                    .font(.subheadline.monospacedDigit())
                    .foregroundStyle(.secondary)
            }
        }
        .padding(24)
        .task {
            do {
                resultURL = try await model.exportVideo { progress = $0 }
            } catch {
                failure = error.localizedDescription
            }
        }
    }

    private func save(_ url: URL) async {
        isSaving = true
        saveError = nil
        defer { isSaving = false }
        do {
            try await PhotoLibrarySaver.save(videoAt: url)
            saved = true
        } catch {
            saveError = error.localizedDescription
        }
    }
}
