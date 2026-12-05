import SwiftUI

enum Theme {
    static let accent = Color(red: 1.0, green: 0.24, blue: 0.53)
    static let accentSecondary = Color(red: 0.55, green: 0.36, blue: 1.0)
    static let gradient = LinearGradient(
        colors: [accent, accentSecondary], startPoint: .topLeading, endPoint: .bottomTrailing
    )
    static let card = Color.white.opacity(0.08)
}

struct PrimaryButtonStyle: ButtonStyle {
    @Environment(\.isEnabled) private var isEnabled

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.headline)
            .foregroundStyle(.white)
            .frame(maxWidth: .infinity)
            .padding(.vertical, 16)
            .background(Capsule().fill(Theme.gradient))
            .opacity(isEnabled ? 1 : 0.35)
            .scaleEffect(configuration.isPressed ? 0.97 : 1)
            .animation(.easeOut(duration: 0.15), value: configuration.isPressed)
    }
}
