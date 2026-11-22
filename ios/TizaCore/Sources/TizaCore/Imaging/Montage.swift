// Port of web/src/imaging/montage.ts.

/// Puts the boxes in a row, in the given order, with `gapPx` of white between them (2 mm at 10 px per mm by default),
/// without labels. Each box keeps its size, unscaled, centred vertically; the montage is as tall as the tallest and the
/// rest is opaque white. Traps, like the web's RangeError, if `order` is empty or names a box that does not exist.
public func composeMontage(_ boxes: [PixelBuffer], order: [Int], gapPx: Int = 20) -> PixelBuffer {
    precondition(!order.isEmpty, "composeMontage: the order is empty")
    let items = order.map { i -> PixelBuffer in
        precondition(boxes.indices.contains(i), "composeMontage: there is no box \(i)")
        return boxes[i]
    }
    let width = items.reduce(0) { $0 + $1.width } + gapPx * (items.count - 1)
    let height = items.map(\.height).max()!
    var data = [UInt8](repeating: 255, count: width * height * 4)
    data.withUnsafeMutableBufferPointer { out in
        var left = 0
        for b in items {
            let top = (height - b.height) / 2
            let rowBytes = b.width * 4
            b.data.withUnsafeBufferPointer { src in
                for y in 0..<b.height {
                    let from = y * rowBytes
                    let to = ((top + y) * width + left) * 4
                    for k in 0..<rowBytes { out[to + k] = src[from + k] }
                }
            }
            left += b.width + gapPx
        }
    }
    return PixelBuffer(width: width, height: height, data: data)
}
