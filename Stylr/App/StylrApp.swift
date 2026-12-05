import AVFoundation
import SwiftUI

@main
struct StylrApp: App {
    @State private var model = EditorModel()

    init() {
        // Play preview audio even when the silent switch is on.
        try? AVAudioSession.sharedInstance().setCategory(.playback, mode: .moviePlayback)
    }

    var body: some Scene {
        WindowGroup {
            RootView()
                .environment(model)
                .preferredColorScheme(.dark)
                .tint(Theme.accent)
        }
    }
}

enum CreateStep: Hashable {
    case clips, sound, quote, editor
}

struct RootView: View {
    @Environment(EditorModel.self) private var model
    @State private var path: [CreateStep] = []

    var body: some View {
        NavigationStack(path: $path) {
            HomeView { path = [.clips] }
                .navigationDestination(for: CreateStep.self) { step in
                    switch step {
                    case .clips: ClipsStepView { path.append(.sound) }
                    case .sound: SoundStepView { path.append(.quote) }
                    case .quote: QuoteStepView { path.append(.editor) }
                    case .editor: EditorView { path = [] }
                    }
                }
        }
        .alert(
            "Something went wrong",
            isPresented: Binding(
                get: { model.errorMessage != nil },
                set: { if !$0 { model.errorMessage = nil } }
            )
        ) {
            Button("OK", role: .cancel) {}
        } message: {
            Text(model.errorMessage ?? "")
        }
    }
}
