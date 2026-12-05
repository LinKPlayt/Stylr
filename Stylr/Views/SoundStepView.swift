import PhotosUI
import SwiftUI
import UniformTypeIdentifiers

struct SoundStepView: View {
    @Environment(EditorModel.self) private var model
    var onNext: () -> Void

    @State private var showFileImporter = false
    @State private var videoItem: PhotosPickerItem?
    @State private var tapTempo = TapTempo()

    var body: some View {
        @Bindable var model = model
        VStack(spacing: 0) {
            ScrollView {
                VStack(alignment: .leading, spacing: 16) {
                    StepHeader(
                        step: 2,
                        title: "Pick a sound",
                        subtitle: "stylr finds the beat and cuts your clips right on it."
                    )

                    Button { showFileImporter = true } label: {
                        OptionCardLabel(
                            icon: "music.note",
                            title: "Import a song",
                            subtitle: "MP3, M4A or WAV from Files",
                            isSelected: model.sound != nil && model.sound?.title != "Sound from video"
                        )
                    }
                    .buttonStyle(.plain)

                    PhotosPicker(selection: $videoItem, matching: .videos, preferredItemEncoding: .current) {
                        OptionCardLabel(
                            icon: "film",
                            title: "Use sound from a video",
                            subtitle: "Pull the audio out of any video in Photos",
                            isSelected: model.sound?.title == "Sound from video"
                        )
                    }
                    .buttonStyle(.plain)

                    Button { model.useNoSound() } label: {
                        OptionCardLabel(
                            icon: "waveform.slash",
                            title: "No sound, I'll add a trending one",
                            subtitle: "Cuts land on a beat grid, then you add the sound in TikTok or Reels",
                            isSelected: model.sound == nil && !model.isAnalyzing
                        )
                    }
                    .buttonStyle(.plain)

                    statusCard
                }
                .padding()
            }
            Button("Next: choose your quote", action: onNext)
                .buttonStyle(PrimaryButtonStyle())
                .disabled(model.isAnalyzing)
                .padding()
        }
        .navigationBarTitleDisplayMode(.inline)
        .fileImporter(isPresented: $showFileImporter, allowedContentTypes: [.audio]) { result in
            if case .success(let url) = result {
                Task { await model.importSong(from: url) }
            }
        }
        .onChange(of: videoItem) { _, item in
            guard let item else { return }
            Task {
                await model.useSound(fromVideo: item)
                videoItem = nil
            }
        }
    }

    @ViewBuilder
    private var statusCard: some View {
        @Bindable var model = model
        VStack(alignment: .leading, spacing: 12) {
            if model.isAnalyzing {
                HStack(spacing: 12) {
                    ProgressView()
                    Text("Finding the beat…").font(.headline)
                }
            } else if let sound = model.sound, let analysis = model.analysis {
                Label(sound.title, systemImage: "music.note").font(.headline).lineLimit(1)
                Text("\(Int(analysis.bpm.rounded())) BPM · \(analysis.beatTimes.count) beats found")
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
            } else {
                Text("Beat grid: \(Int(model.manualBPM)) BPM").font(.headline)
                Text("Tap along to the sound you plan to use, or set the tempo. Line up the sound's first beat with the start of the video when you post.")
                    .font(.footnote)
                    .foregroundStyle(.secondary)
                HStack {
                    Stepper("Tempo", value: $model.manualBPM, in: 60...200, step: 1)
                        .labelsHidden()
                    Spacer()
                    Button {
                        if let bpm = tapTempo.tap() { model.manualBPM = bpm }
                    } label: {
                        Label("Tap tempo", systemImage: "hand.tap.fill")
                            .padding(.horizontal, 16)
                            .padding(.vertical, 10)
                            .background(Theme.gradient, in: Capsule())
                            .foregroundStyle(.white)
                    }
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(16)
        .background(Theme.card, in: RoundedRectangle(cornerRadius: 16))
    }
}
