import SwiftUI

struct HomeView: View {
    @Environment(EditorModel.self) private var model
    var onStart: () -> Void

    var body: some View {
        @Bindable var model = model
        VStack(spacing: 28) {
            Spacer()
            VStack(spacing: 12) {
                Text("stylr")
                    .font(.system(size: 72, weight: .black, design: .rounded))
                    .foregroundStyle(Theme.gradient)
                Text("Your clips. A beat. A quote that hits.")
                    .font(.title3.weight(.medium))
                    .foregroundStyle(.secondary)
                    .multilineTextAlignment(.center)
            }
            Spacer()
            VStack(alignment: .leading, spacing: 10) {
                Text("How long?").font(.headline)
                Picker("Length", selection: $model.length) {
                    ForEach(EditLength.allCases) { Text($0.label).tag($0) }
                }
                .pickerStyle(.segmented)
            }
            Button {
                model.startNewEdit()
                onStart()
            } label: {
                Label("New edit", systemImage: "sparkles")
            }
            .buttonStyle(PrimaryButtonStyle())
        }
        .padding(24)
    }
}
