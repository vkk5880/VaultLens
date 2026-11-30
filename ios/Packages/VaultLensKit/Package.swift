// swift-tools-version: 6.2
import PackageDescription

let package = Package(
    name: "VaultLensKit",
    platforms: [
        .iOS(.v18)
    ],
    products: [
        .library(name: "VaultLensContracts", targets: ["VaultLensContracts"]),
        .library(name: "VaultLensCrypto", targets: ["VaultLensCrypto"]),
        .library(name: "VaultLensPolicy", targets: ["VaultLensPolicy"]),
        .library(name: "VaultLensStorage", targets: ["VaultLensStorage"]),
        .library(name: "VaultLensTools", targets: ["VaultLensTools"]),
        .library(name: "VaultLensAI", targets: ["VaultLensAI"]),
        .library(name: "VaultLensSync", targets: ["VaultLensSync"]),
        .library(name: "VaultLensUI", targets: ["VaultLensUI"]),
    ],
    dependencies: [
        .package(url: "https://github.com/firebase/firebase-ios-sdk.git", exact: "13.2.0"),
        .package(url: "https://github.com/google/GoogleSignIn-iOS.git", exact: "10.1.0"),
    ],
    targets: [
        .target(
            name: "VaultLensContracts",
            dependencies: []
        ),
        .target(
            name: "VaultLensCrypto",
            dependencies: [
                "VaultLensContracts",
            ]
        ),
        .target(
            name: "VaultLensPolicy",
            dependencies: [
                "VaultLensContracts",
            ]
        ),
        .target(
            name: "VaultLensStorage",
            dependencies: [
                "VaultLensContracts",
                "VaultLensCrypto",
            ],
            linkerSettings: [
                .linkedLibrary("sqlite3"),
            ]
        ),
        .target(
            name: "VaultLensTools",
            dependencies: [
                "VaultLensContracts",
                "VaultLensPolicy",
                "VaultLensStorage",
            ]
        ),
        .target(
            name: "VaultLensAI",
            dependencies: [
                "VaultLensContracts",
                "VaultLensPolicy",
                "VaultLensStorage",
                "VaultLensTools",
                .product(name: "FirebaseCore", package: "firebase-ios-sdk"),
                .product(name: "FirebaseAILogic", package: "firebase-ios-sdk"),
                .product(name: "FirebaseRemoteConfig", package: "firebase-ios-sdk"),
            ]
        ),
        .target(
            name: "VaultLensSync",
            dependencies: [
                "VaultLensContracts",
                "VaultLensCrypto",
                "VaultLensPolicy",
                "VaultLensStorage",
                .product(name: "FirebaseCore", package: "firebase-ios-sdk"),
                .product(name: "FirebaseAuth", package: "firebase-ios-sdk"),
                .product(name: "FirebaseFirestore", package: "firebase-ios-sdk"),
                .product(name: "GoogleSignIn", package: "GoogleSignIn-iOS"),
            ]
        ),
        .target(
            name: "VaultLensUI",
            dependencies: [
                "VaultLensContracts",
                "VaultLensCrypto",
                "VaultLensPolicy",
                "VaultLensStorage",
                "VaultLensTools",
                "VaultLensAI",
                "VaultLensSync",
            ]
        ),
        .testTarget(
            name: "VaultLensCryptoTests",
            dependencies: [
                "VaultLensContracts",
                "VaultLensCrypto",
                "VaultLensSync",
            ]
        ),
        .testTarget(
            name: "VaultLensCoreTests",
            dependencies: [
                "VaultLensContracts",
                "VaultLensPolicy",
                "VaultLensStorage",
                "VaultLensTools",
                "VaultLensAI",
            ]
        ),
        .testTarget(
            name: "VaultLensUITests",
            dependencies: [
                "VaultLensContracts",
                "VaultLensCrypto",
                "VaultLensPolicy",
                "VaultLensStorage",
                "VaultLensTools",
                "VaultLensAI",
                "VaultLensSync",
                "VaultLensUI",
            ]
        ),
    ],
    swiftLanguageModes: [.v5]
)
