import UIKit

/// Draws quote text into an image. The same image is used in the live preview and in the
/// exported video, so what you see is exactly what you post.
enum QuoteRenderer {
    static func render(text: String, style: TextStyle, canvas: CGSize) -> UIImage {
        let fontSize = fontSize(for: text, canvas: canvas)
        let font = style.font.uiFont(size: fontSize)
        let maxWidth = canvas.width * 0.82
        let padding = (fontSize * 0.55).rounded()

        let paragraph = NSMutableParagraphStyle()
        paragraph.alignment = .center
        paragraph.lineSpacing = fontSize * 0.12
        paragraph.lineBreakMode = .byWordWrapping

        var attributes: [NSAttributedString.Key: Any] = [.font: font, .paragraphStyle: paragraph]
        switch style.look {
        case .outline:
            attributes[.foregroundColor] = UIColor.white
            attributes[.strokeColor] = UIColor.black
            attributes[.strokeWidth] = -4.0 // negative = fill + stroke
        case .shadow:
            attributes[.foregroundColor] = UIColor.white
            let shadow = NSShadow()
            shadow.shadowColor = UIColor.black.withAlphaComponent(0.75)
            shadow.shadowBlurRadius = fontSize * 0.25
            shadow.shadowOffset = CGSize(width: 0, height: fontSize * 0.05)
            attributes[.shadow] = shadow
        case .boxed:
            attributes[.foregroundColor] = UIColor.black
        }

        let string = NSAttributedString(string: text, attributes: attributes)
        let bounds = string.boundingRect(
            with: CGSize(width: maxWidth, height: .greatestFiniteMagnitude),
            options: [.usesLineFragmentOrigin, .usesFontLeading],
            context: nil
        )
        let textSize = CGSize(width: ceil(bounds.width) + 2, height: ceil(bounds.height) + 2)
        let imageSize = CGSize(width: textSize.width + padding * 2, height: textSize.height + padding * 2)

        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        format.opaque = false
        return UIGraphicsImageRenderer(size: imageSize, format: format).image { _ in
            if style.look == .boxed {
                UIColor.white.setFill()
                let box = CGRect(origin: .zero, size: imageSize).insetBy(dx: padding * 0.35, dy: padding * 0.35)
                UIBezierPath(roundedRect: box, cornerRadius: fontSize * 0.4).fill()
            }
            string.draw(
                with: CGRect(origin: CGPoint(x: padding, y: padding), size: textSize),
                options: [.usesLineFragmentOrigin, .usesFontLeading],
                context: nil
            )
        }
    }

    private static func fontSize(for text: String, canvas: CGSize) -> CGFloat {
        let factor: CGFloat
        switch text.count {
        case ..<90: factor = 0.060
        case ..<160: factor = 0.051
        default: factor = 0.044
        }
        return (canvas.width * factor).rounded()
    }
}

/// The rendered quote and where it sits on the 1080×1920 canvas.
struct QuoteOverlay {
    /// Shown from the start.
    let setupImage: UIImage
    /// Setup + punchline, swapped in at `revealTime`.
    let fullImage: UIImage?
    /// Frame on the canvas in top-left-origin coordinates. Images are pinned to its top.
    let frame: CGRect
    let revealTime: Double?

    init(quote: Quote, style: TextStyle, canvas: CGSize, revealTime: Double?) {
        let punchline = quote.punchline?.trimmingCharacters(in: .whitespacesAndNewlines)
        if let punchline, !punchline.isEmpty, let revealTime {
            setupImage = QuoteRenderer.render(text: quote.text, style: style, canvas: canvas)
            fullImage = QuoteRenderer.render(text: quote.text + "\n\n" + punchline, style: style, canvas: canvas)
            self.revealTime = revealTime
        } else if let punchline, !punchline.isEmpty {
            // Edit too short for a reveal: show everything at once.
            setupImage = QuoteRenderer.render(text: quote.text + "\n\n" + punchline, style: style, canvas: canvas)
            fullImage = nil
            self.revealTime = nil
        } else {
            setupImage = QuoteRenderer.render(text: quote.text, style: style, canvas: canvas)
            fullImage = nil
            self.revealTime = nil
        }

        // Lay out using the final (largest) block so the setup text doesn't jump on reveal.
        let reference = fullImage ?? setupImage
        let width = max(setupImage.size.width, reference.size.width)
        let height = reference.size.height
        let margin = canvas.height * 0.09
        let centeredTop = canvas.height * style.position.anchorY - height / 2
        let top = min(max(margin, centeredTop), max(margin, canvas.height - margin - height))
        frame = CGRect(x: (canvas.width - width) / 2, y: top, width: width, height: height)
    }

    func setupOpacity(at time: Double) -> Double {
        guard let revealTime, fullImage != nil else { return 1 }
        return time < revealTime ? 1 : 0
    }

    func fullOpacity(at time: Double) -> Double {
        guard let revealTime, fullImage != nil else { return 0 }
        return time < revealTime ? 0 : 1
    }
}

/// Text animation as a pure function of time, shared by the preview and the exporter.
enum TextMotion {
    static let pulsePeak = 1.07
    static let pulseDecay = 0.18
    static let popDuration = 0.35

    static func scale(at time: Double, animation: TextAnimation, pulseTimes: [Double]) -> Double {
        switch animation {
        case .none:
            return 1
        case .popIn:
            guard time < popDuration else { return 1 }
            return 0.6 + 0.4 * easeOutBack(max(0, time) / popDuration)
        case .pulse:
            guard let last = pulseTimes.last(where: { $0 <= time }) else { return 1 }
            let elapsed = time - last
            guard elapsed < pulseDecay else { return 1 }
            return 1 + (pulsePeak - 1) * (1 - elapsed / pulseDecay)
        }
    }

    static func opacity(at time: Double, animation: TextAnimation) -> Double {
        guard animation == .popIn else { return 1 }
        return min(1, max(0, time) / (popDuration * 0.5))
    }

    private static func easeOutBack(_ x: Double) -> Double {
        let c1 = 1.70158
        let c3 = c1 + 1
        return 1 + c3 * pow(x - 1, 3) + c1 * pow(x - 1, 2)
    }
}
