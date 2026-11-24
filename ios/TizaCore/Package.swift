// swift-tools-version: 6.2
import PackageDescription

let package = Package(
    name: "TizaCore",
    platforms: [.iOS(.v26), .macOS(.v14)],
    products: [
        .library(name: "TizaCore", targets: ["TizaCore"])
    ],
    targets: [
        .target(name: "TizaCore"),
        .testTarget(
            name: "TizaCoreTests",
            dependencies: ["TizaCore"],
            // Copy of shared/vectors, made with `npm run vectors:sync`. Not edited here.
            resources: [.copy("Vectors")]
        ),
    ]
)
