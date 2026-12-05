import Foundation

/// Small, dependency-free radix-2 FFT. Fast enough for beat tracking at 11 kHz.
/// (A later optimisation is swapping this for Accelerate/vDSP.)
struct FFT {
    let size: Int
    private let cosTable: [Double]
    private let sinTable: [Double]
    private let bitReversed: [Int]

    init(size: Int) {
        precondition(size > 1 && size & (size - 1) == 0, "FFT size must be a power of two")
        self.size = size
        let levels = size.trailingZeroBitCount
        bitReversed = (0..<size).map { index in
            var x = index
            var reversed = 0
            for _ in 0..<levels {
                reversed = (reversed << 1) | (x & 1)
                x >>= 1
            }
            return reversed
        }
        cosTable = (0..<size / 2).map { cos(2 * Double.pi * Double($0) / Double(size)) }
        sinTable = (0..<size / 2).map { sin(2 * Double.pi * Double($0) / Double(size)) }
    }

    /// In-place forward transform.
    func transform(real: inout [Double], imag: inout [Double]) {
        let n = size
        for i in 0..<n {
            let j = bitReversed[i]
            if j > i {
                real.swapAt(i, j)
                imag.swapAt(i, j)
            }
        }
        var length = 2
        while length <= n {
            let half = length / 2
            let step = n / length
            var blockStart = 0
            while blockStart < n {
                for j in 0..<half {
                    let k = j * step
                    let wr = cosTable[k]
                    let wi = -sinTable[k]
                    let a = blockStart + j
                    let b = a + half
                    let tr = real[b] * wr - imag[b] * wi
                    let ti = real[b] * wi + imag[b] * wr
                    real[b] = real[a] - tr
                    imag[b] = imag[a] - ti
                    real[a] += tr
                    imag[a] += ti
                }
                blockStart += length
            }
            length <<= 1
        }
    }
}
