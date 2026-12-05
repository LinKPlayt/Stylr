import PhotosUI
import SwiftUI

struct ClipsStepView: View {
    @Environment(EditorModel.self) private var model
    var onNext: () -> Void

    @State private var selection: [PhotosPickerItem] = []
    private let columns = [GridItem(.adaptive(minimum: 100), spacing: 8)]

    var body: some View {
        VStack(spacing: 0) {
            ScrollView {
                VStack(alignment: .leading, spacing: 20) {
                    StepHeader(
                        step: 1,
                        title: "Add your clips",
                        subtitle: "3–10 videos of you work best: walking, posing, laughing, getting ready. Anything with movement."
                    )
                    LazyVGrid(columns: columns, spacing: 8) {
                        PhotosPicker(
                            selection: $selection,
                            maxSelectionCount: 20,
                            selectionBehavior: .ordered,
                            matching: .videos,
                            preferredItemEncoding: .current
                        ) {
                            addTile
                        }
                        ForEach(model.clips) { clip in
                            ClipTile(clip: clip) { model.removeClip(clip) }
                        }
                    }
                    if model.isImportingClips {
                        ProgressView("Importing…").frame(maxWidth: .infinity)
                    }
                }
                .padding()
            }
            Button("Next: pick a sound", action: onNext)
                .buttonStyle(PrimaryButtonStyle())
                .disabled(model.clips.isEmpty || model.isImportingClips)
                .padding()
        }
        .navigationBarTitleDisplayMode(.inline)
        .onChange(of: selection) { _, items in
            guard !items.isEmpty else { return }
            Task {
                await model.importClips(items)
                selection = []
            }
        }
    }

    private var addTile: some View {
        VStack(spacing: 6) {
            Image(systemName: "plus").font(.title.weight(.bold))
            Text("Add").font(.caption.weight(.semibold))
        }
        .foregroundStyle(Theme.accent)
        .frame(maxWidth: .infinity)
        .aspectRatio(9.0 / 16.0, contentMode: .fit)
        .background(Theme.card, in: RoundedRectangle(cornerRadius: 12))
        .overlay(
            RoundedRectangle(cornerRadius: 12)
                .strokeBorder(Theme.accent.opacity(0.6), style: StrokeStyle(lineWidth: 1.5, dash: [6]))
        )
    }
}

private struct ClipTile: View {
    let clip: VideoClip
    let onRemove: () -> Void

    var body: some View {
        Color.black
            .aspectRatio(9.0 / 16.0, contentMode: .fit)
            .overlay {
                if let thumbnail = clip.thumbnail {
                    Image(uiImage: thumbnail).resizable().scaledToFill()
                }
            }
            .clipShape(RoundedRectangle(cornerRadius: 12))
            .overlay(alignment: .bottomLeading) {
                Text(String(format: "%.1fs", clip.duration))
                    .font(.caption2.weight(.bold))
                    .padding(.horizontal, 6)
                    .padding(.vertical, 3)
                    .background(.black.opacity(0.6), in: Capsule())
                    .padding(6)
            }
            .overlay(alignment: .topTrailing) {
                Button(action: onRemove) {
                    Image(systemName: "xmark.circle.fill")
                        .font(.title3)
                        .symbolRenderingMode(.palette)
                        .foregroundStyle(.white, .black.opacity(0.6))
                }
                .padding(4)
            }
    }
}
