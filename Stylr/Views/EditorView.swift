import SwiftUI

struct EditorView: View {
    @Environment(EditorModel.self) private var model
    var onDone: () -> Void

    @State private var showExport = false

    var body: some View {
        @Bindable var model = model
        VStack(spacing: 14) {
            previewCanvas
                .frame(maxWidth: .infinity, maxHeight: .infinity)

            VStack(spacing: 12) {
                Picker("Length", selection: $model.length) {
                    ForEach(EditLength.allCases) { Text($0.label).tag($0) }
                }
                .pickerStyle(.segmented)

                Picker("Cuts", selection: $model.pace) {
                    ForEach(CutPace.allCases) { Text($0.label).tag($0) }
                }
                .pickerStyle(.segmented)

                HStack(spacing: 8) {
                    OptionMenu(title: "Look", icon: "textformat", selection: $model.style.look)
                    OptionMenu(title: "Font", icon: "character", selection: $model.style.font)
                    OptionMenu(title: "Position", icon: "arrow.up.and.down", selection: $model.style.position)
                    OptionMenu(title: "Motion", icon: "waveform", selection: $model.style.animation)
                }

                HStack(spacing: 12) {
                    Button {
                        model.remix()
                    } label: {
                        Label("Remix", systemImage: "shuffle")
                            .font(.headline)
                            .frame(maxWidth: .infinity)
                            .padding(.vertical, 16)
                            .background(Theme.card, in: Capsule())
                    }
                    .buttonStyle(.plain)

                    Button {
                        showExport = true
                    } label: {
                        Label("Export", systemImage: "square.and.arrow.up")
                    }
                    .buttonStyle(PrimaryButtonStyle())
                    .disabled(model.plan == nil || model.isBuilding)
                }
            }
        }
        .padding()
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .principal) {
                if let plan = model.plan {
                    Text("\(plan.segments.count) cuts · \(String(format: "%.1fs", plan.duration))")
                        .font(.subheadline.weight(.semibold))
                }
            }
        }
        .task(id: model.buildKey) { await model.rebuild() }
        .task(id: model.overlayKey) { model.refreshOverlay() }
        .onDisappear { model.preview.pause() }
        .sheet(isPresented: $showExport) {
            ExportView(onDone: {
                showExport = false
                onDone()
            })
            .presentationDetents([.medium])
            .interactiveDismissDisabled()
        }
    }

    private var previewCanvas: some View {
        ZStack {
            Color.black
            PlayerLayerView(player: model.preview.player)
            if let overlay = model.overlay {
                QuoteOverlayView(
                    overlay: overlay,
                    animation: model.style.animation,
                    pulseTimes: model.pulseTimes,
                    preview: model.preview
                )
            }
            if model.isBuilding && model.plan == nil {
                ProgressView().controlSize(.large)
            }
            if !model.preview.isPlaying {
                Image(systemName: "play.fill")
                    .font(.system(size: 44))
                    .foregroundStyle(.white.opacity(0.85))
            }
        }
        .aspectRatio(9.0 / 16.0, contentMode: .fit)
        .clipShape(RoundedRectangle(cornerRadius: 20))
        .contentShape(Rectangle())
        .onTapGesture { model.preview.togglePlayback() }
    }
}

/// Draws the quote over the preview player, animated from the player's clock with the same
/// math the exporter uses.
private struct QuoteOverlayView: View {
    let overlay: QuoteOverlay
    let animation: TextAnimation
    let pulseTimes: [Double]
    let preview: PreviewPlayer

    var body: some View {
        GeometryReader { geometry in
            let k = geometry.size.width / VideoComposer.renderSize.width
            let time = preview.currentTime
            ZStack(alignment: .top) {
                Image(uiImage: overlay.setupImage)
                    .resizable()
                    .frame(width: overlay.setupImage.size.width * k, height: overlay.setupImage.size.height * k)
                    .opacity(overlay.setupOpacity(at: time))
                if let fullImage = overlay.fullImage {
                    Image(uiImage: fullImage)
                        .resizable()
                        .frame(width: fullImage.size.width * k, height: fullImage.size.height * k)
                        .opacity(overlay.fullOpacity(at: time))
                }
            }
            .frame(width: overlay.frame.width * k, height: overlay.frame.height * k, alignment: .top)
            .scaleEffect(TextMotion.scale(at: time, animation: animation, pulseTimes: pulseTimes))
            .opacity(TextMotion.opacity(at: time, animation: animation))
            .position(x: overlay.frame.midX * k, y: overlay.frame.midY * k)
        }
        .allowsHitTesting(false)
    }
}
