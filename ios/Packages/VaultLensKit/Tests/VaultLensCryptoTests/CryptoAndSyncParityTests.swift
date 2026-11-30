import Foundation
import XCTest
import VaultLensContracts
import VaultLensCrypto
import VaultLensSync

final class CryptoAndSyncParityTests: XCTestCase {
    private static let namespace = "11111111-1111-4111-8111-111111111111"
    private static let keyId = "22222222-2222-4222-8222-222222222222"
    private static let operationId = "33333333-3333-4333-8333-333333333333"
    private static let deviceId = "44444444-4444-4444-8444-444444444444"
    private static let recordId = "55555555-5555-4555-8555-555555555555"
    private static let targetRevision = "66666666-6666-4666-8666-666666666666"
    private static let nextRevision = "77777777-7777-4777-8777-777777777777"
    private static let profileId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"
    private static let uid = "aliceGoogleUid01"

    private static let goldenEnvelopeJson =
        #"{"version":1,"namespace":"11111111-1111-4111-8111-111111111111","keyId":"22222222-2222-4222-8222-222222222222","kdf":{"version":1,"iterations":600000,"salt":"az9Eo41z_kGfu548ufIL_w"},"wrapped":{"iv":"q03cMCNpokfh5Sab","ciphertext":"-pHPOy4XF9FSqIhO7FbTnKRX4y2qts_DKIfef0Dor7bnW8HAsEXqrOWbf8MVNr0f"},"canary":{"iv":"QarkM2ugE6wbw-Yv","ciphertext":"rYuxfkAnlITm8ZpHNL9179m2u8u2usgPhxDlMTRRcSNWuwj-OGSQ"}}"#

    private static let goldenSyncWire =
        #"{"version":1,"operationId":"33333333-3333-4333-8333-333333333333","uid":"aliceGoogleUid01","namespace":"11111111-1111-4111-8111-111111111111","tier":"NORMAL","deviceId":"44444444-4444-4444-8444-444444444444","generation":1,"policyEpoch":5,"recordId":"55555555-5555-4555-8555-555555555555","localRevision":1,"baseRevision":null,"targetRevision":"66666666-6666-4666-8666-666666666666","tombstone":false,"sealed":{"identity":{"version":1,"purpose":"sync","namespace":"11111111-1111-4111-8111-111111111111","tier":"NORMAL","id":"55555555-5555-4555-8555-555555555555","revision":1,"schemaVersion":1,"keyId":"22222222-2222-4222-8222-222222222222","manifestId":null,"chunkIndex":null,"chunkCount":null},"iv":"z3vEGuJsIqeY-vG8","ciphertext":"K1nGjnS6ivgAIcUgYQ3uKfEcMfwzaaR47xNQPspxMqh9_y-i1zn7bcjszVnHWUELLgGY_ekmEG87CBv9SKEbrwdU5TE6Q0OJPPrjrAMXEVbwK1bCThfpyXCKVx3Blh66YakvLTewaWVQJvBs"}}"#

    private static let goldenSyncDigest =
        "331069009f08b9b8a27df033a384f3aefbaa911730e4e0702ce29152299acb79"

    // MARK: - 1. Base64Url Round-Trip & Strict Alphabet Validation

    func testBase64UrlRoundTripAndStrictRejectionOfPaddingPlusAndSlash() throws {
        XCTAssertEqual(Base64Url.encode(Data()), "")
        XCTAssertEqual(try Base64Url.decode(""), Data())

        // High-bit byte sequences guaranteed to emit '-' (62) and '_' (63) in Base64URL
        let trickySamples: [Data] = [
            Data([0xFB]),
            Data([0xFF, 0xFE]),
            Data([0xFB, 0xFF, 0xBF]),
            Data((0..<12).map { UInt8(($0 * 37 + 0xF0) & 0xFF) }),
            Data((0..<16).map { UInt8(($0 * 53 + 0xA5) & 0xFF) }),
            Data((0..<32).map { UInt8(($0 * 29 + 0xFF) & 0xFF) }),
            Data((0..<49).map { UInt8(($0 * 17 + 0xC3) & 0xFF) }),
        ]

        for sample in trickySamples {
            let encoded = Base64Url.encode(sample)
            XCTAssertFalse(encoded.contains("="), "Base64Url output must never contain '=' padding")
            XCTAssertFalse(encoded.contains("+"), "Base64Url output must never contain '+'")
            XCTAssertFalse(encoded.contains("/"), "Base64Url output must never contain '/'")

            let decoded = try Base64Url.decode(encoded)
            XCTAssertEqual(decoded, sample)

            let bounded = try Base64Url.decode(encoded, minBytes: sample.count, maxBytes: sample.count)
            XCTAssertEqual(bounded, sample)
        }

        // Strict rejection of '=', '+', '/', invalid mod-4 length, whitespace, and non-canonical trailing bits
        let invalidInputs = [
            "AQ==",          // '=' padding rejected
            "AQI=",          // single '=' padding rejected
            "-w+A",          // '+' rejected
            "_w/A",          // '/' rejected
            "A",             // utf8.count % 4 == 1 rejected
            "AB",            // non-canonical trailing bits (canonical for 0x00 is "AA")
            "AQ ID",         // whitespace rejected
            "AQID\n",        // newline rejected
        ]

        for candidate in invalidInputs {
            XCTAssertThrowsError(try Base64Url.decode(candidate), "Expected rejection for: \(candidate)") { error in
                guard let cryptoError = error as? VaultCryptoError else {
                    return XCTFail("Expected VaultCryptoError for \(candidate), got \(error)")
                }
                if case .invalidBase64Url = cryptoError {
                    XCTAssertEqual(cryptoError.safeErrorCode, .invalidInput)
                } else {
                    XCTFail("Expected .invalidBase64Url, got \(cryptoError)")
                }
            }
        }

        // Byte-count bounds enforcement
        let ivEncoded = Base64Url.encode(Data(repeating: 0x42, count: 12))
        XCTAssertEqual(ivEncoded.count, 16)
        XCTAssertThrowsError(try Base64Url.decode(ivEncoded, minBytes: 16, maxBytes: 32))
        XCTAssertThrowsError(try Base64Url.decode(ivEncoded, minBytes: 1, maxBytes: 8))
    }

    // MARK: - 2. EnvelopeAad Exact Cross-Platform UTF-8 JSON Byte Strings

    func testEnvelopeAadMatchesCrossPlatformVectorByteStrings() throws {
        let salt = "az9Eo41z_kGfu548ufIL_w"

        let wrapAad = EnvelopeAad.wrappingAad(
            version: 1,
            namespace: Self.namespace,
            keyId: Self.keyId,
            kdfVersion: 1,
            iterations: 600_000,
            saltBase64Url: salt
        )
        let expectedWrapAad =
            #"[1,"wrap","11111111-1111-4111-8111-111111111111","22222222-2222-4222-8222-222222222222",1,600000,"az9Eo41z_kGfu548ufIL_w"]"#
        XCTAssertEqual(String(decoding: wrapAad, as: UTF8.self), expectedWrapAad)

        let canaryAad = EnvelopeAad.canaryAad(
            version: 1,
            namespace: Self.namespace,
            keyId: Self.keyId
        )
        let expectedCanaryAad =
            #"[1,"canary","11111111-1111-4111-8111-111111111111","22222222-2222-4222-8222-222222222222"]"#
        XCTAssertEqual(String(decoding: canaryAad, as: UTF8.self), expectedCanaryAad)

        let vaultRecordAad = EnvelopeAad.recordAad(
            version: 1,
            purpose: EnvelopePurpose.record.rawValue,
            namespace: Self.namespace,
            tier: .vault,
            recordId: Self.recordId,
            revision: 3,
            schemaVersion: 1,
            keyId: Self.keyId
        )
        let expectedVaultRecordAad =
            #"[1,"record","11111111-1111-4111-8111-111111111111","VAULT","55555555-5555-4555-8555-555555555555",3,1,"22222222-2222-4222-8222-222222222222",null,null,null]"#
        XCTAssertEqual(String(decoding: vaultRecordAad, as: UTF8.self), expectedVaultRecordAad)

        let syncIdentity = try EnvelopeIdentity(
            version: 1,
            purpose: .sync,
            namespace: Self.namespace,
            tier: .normal,
            id: Self.recordId,
            revision: 1,
            schemaVersion: 1,
            keyId: Self.keyId
        )
        let baseSyncData = EnvelopeAad.authenticatedData(syncIdentity)
        let baseSyncString = String(decoding: baseSyncData, as: UTF8.self)
        let expectedBaseSyncAad =
            #"[1,"sync","11111111-1111-4111-8111-111111111111","NORMAL","55555555-5555-4555-8555-555555555555",1,1,"22222222-2222-4222-8222-222222222222",null,null,null]"#
        XCTAssertEqual(baseSyncString, expectedBaseSyncAad)

        let outerStringRevAad = EnvelopeAad.outerSyncAad(
            baseAadString: baseSyncString,
            uid: Self.uid,
            operationId: Self.operationId,
            deviceId: Self.deviceId,
            generation: 1,
            baseRevision: nil as String?,
            targetRevision: Self.targetRevision,
            tombstone: false
        )
        let expectedOuterStringRevAad =
            #"["[1,\"sync\",\"11111111-1111-4111-8111-111111111111\",\"NORMAL\",\"55555555-5555-4555-8555-555555555555\",1,1,\"22222222-2222-4222-8222-222222222222\",null,null,null]","aliceGoogleUid01","33333333-3333-4333-8333-333333333333","44444444-4444-4444-8444-444444444444",1,null,"66666666-6666-4666-8666-666666666666",false]"#
        XCTAssertEqual(String(decoding: outerStringRevAad, as: UTF8.self), expectedOuterStringRevAad)
        XCTAssertEqual(
            SyncCrypto.computeSyncAad(
                identity: syncIdentity,
                uid: Self.uid,
                operationId: Self.operationId,
                deviceId: Self.deviceId,
                generation: 1,
                baseRevision: nil,
                targetRevision: Self.targetRevision,
                tombstone: false
            ),
            outerStringRevAad
        )

        let outerIntRevAad = EnvelopeAad.outerSyncAad(
            baseAadString: baseSyncString,
            uid: Self.uid,
            operationId: Self.operationId,
            deviceId: Self.deviceId,
            generation: 2,
            baseRevision: 1 as Int64?,
            targetRevision: 2 as Int64,
            tombstone: true
        )
        let expectedOuterIntRevAad =
            #"["[1,\"sync\",\"11111111-1111-4111-8111-111111111111\",\"NORMAL\",\"55555555-5555-4555-8555-555555555555\",1,1,\"22222222-2222-4222-8222-222222222222\",null,null,null]","aliceGoogleUid01","33333333-3333-4333-8333-333333333333","44444444-4444-4444-8444-444444444444",2,1,2,true]"#
        XCTAssertEqual(String(decoding: outerIntRevAad, as: UTF8.self), expectedOuterIntRevAad)
    }

    // MARK: - 3. KeyDerivation, KeyEnvelopeCodec, VaultSession & VaultBackupArchiveCodec

    func testKeyDerivationBoundsAndKeyEnvelopeCanaryVerification() throws {
        XCTAssertEqual(KeyDerivation.defaultIterations, 600_000)
        XCTAssertEqual(KeyDerivation.minIterations, 600_000)
        XCTAssertEqual(KeyDerivation.maxIterations, 2_000_000)
        XCTAssertEqual(KeyEnvelope.canaryString, "VaultLens:key-canary:v1")

        let salt = try KeyDerivation.generateSalt(byteCount: 16)
        XCTAssertEqual(salt.count, 16)

        // Reject iteration count < 600_000 and > 2_000_000, empty passphrase, and short salt
        XCTAssertThrowsError(try KeyDerivation.freshKdfParams(iterations: 599_999))
        XCTAssertThrowsError(try KeyDerivation.deriveKek(passphrase: "correct-horse-battery", salt: salt, iterations: 599_999))
        XCTAssertThrowsError(try KeyDerivation.deriveKek(passphrase: "correct-horse-battery", salt: salt, iterations: 100_000))
        XCTAssertThrowsError(try KeyDerivation.deriveKek(passphrase: "correct-horse-battery", salt: salt, iterations: 2_000_001))
        XCTAssertThrowsError(try KeyDerivation.deriveKek(passphrase: "", salt: salt, iterations: 600_000))
        XCTAssertThrowsError(try KeyDerivation.deriveKek(passphrase: "valid", salt: Data(repeating: 1, count: 15), iterations: 600_000))

        // Deterministic PBKDF2-HMAC-SHA256 at 600,000 iterations without trimming whitespace
        let kekA = try KeyDerivation.deriveKek(passphrase: "  vault-pass-v1  ", salt: salt, iterations: 600_000)
        let kekB = try KeyDerivation.deriveKek(passphrase: "  vault-pass-v1  ", salt: salt, iterations: 600_000)
        let kekTrimmed = try KeyDerivation.deriveKek(passphrase: "vault-pass-v1", salt: salt, iterations: 600_000)
        XCTAssertEqual(kekA.count, 32)
        XCTAssertEqual(kekA, kekB)
        XCTAssertNotEqual(kekA, kekTrimmed)

        // KeyEnvelopeCodec create & unlock round-trip + wrong passphrase failure + canary tampering failure
        let created = try KeyEnvelopeCodec.create(
            passphrase: "  vault-pass-v1  ",
            namespace: Self.namespace,
            keyId: Self.keyId
        )
        XCTAssertEqual(created.dek.count, 32)
        XCTAssertEqual(created.envelope.kdf.iterations, 600_000)
        XCTAssertEqual(created.envelope.wrapIv.count, 16)
        XCTAssertEqual(created.envelope.canaryIv.count, 16)

        let unlockedDek = try KeyEnvelopeCodec.unlock(
            envelope: created.envelope,
            passphrase: "  vault-pass-v1  "
        )
        XCTAssertEqual(unlockedDek, created.dek)

        XCTAssertThrowsError(
            try KeyEnvelopeCodec.unlock(envelope: created.envelope, passphrase: "wrong-passphrase")
        ) { error in
            XCTAssertEqual(error as? VaultCryptoError, .authenticationFailed)
            XCTAssertEqual((error as? VaultCryptoError)?.safeErrorCode, .policyDenied)
        }

        // Tamper with canaryCiphertext while keeping wrappedKey valid -> canary check MUST fail closed
        var tamperedCanaryBytes = try Base64Url.decode(created.envelope.canaryCiphertext)
        tamperedCanaryBytes[0] ^= 0xFF
        let tamperedCanaryEnvelope = KeyEnvelope(
            version: created.envelope.version,
            namespace: created.envelope.namespace,
            keyId: created.envelope.keyId,
            kdf: created.envelope.kdf,
            wrapIv: created.envelope.wrapIv,
            wrappedKey: created.envelope.wrappedKey,
            canaryIv: created.envelope.canaryIv,
            canaryCiphertext: Base64Url.encode(tamperedCanaryBytes)
        )
        XCTAssertThrowsError(
            try KeyEnvelopeCodec.unlock(envelope: tamperedCanaryEnvelope, passphrase: "  vault-pass-v1  ")
        ) { error in
            XCTAssertEqual(error as? VaultCryptoError, .authenticationFailed)
        }

        // Cross-platform golden WebCrypto KeyEnvelope unlock parity
        let goldenEnv = try JSONDecoder().decode(
            KeyEnvelope.self,
            from: Data(Self.goldenEnvelopeJson.utf8)
        )
        let goldenDek = try KeyEnvelopeCodec.unlock(
            envelope: goldenEnv,
            passphrase: "vault-passphrase-!@#"
        )
        XCTAssertEqual(goldenDek.count, 32)
    }

    func testVaultSessionSealOpenLockZeroizationAndBackupArchiveRoundTrip() throws {
        let passphrase = "vault-session-passphrase-2026!"
        let created = try KeyEnvelopeCodec.create(
            passphrase: passphrase,
            namespace: Self.namespace,
            keyId: Self.keyId
        )

        let budget = KeyUsageBudget()
        let session = VaultSession(keyUsageBudget: budget, initialLockEpoch: 0)
        XCTAssertFalse(session.isUnlocked)
        XCTAssertEqual(session.lockEpoch, 0)

        final class LockedEpochsBox: @unchecked Sendable {
            private let lock = NSLock()
            private var epochs: [Int64] = []

            func append(_ epoch: Int64) {
                lock.withLock {
                    epochs.append(epoch)
                }
            }

            func snapshot() -> [Int64] {
                lock.withLock { epochs }
            }
        }

        let lockedEpochsBox = LockedEpochsBox()
        _ = session.addLockListener { epoch in
            lockedEpochsBox.append(epoch)
        }

        // Wrong passphrase increments failed unlock counter and keeps Vault locked
        XCTAssertThrowsError(try session.unlock(envelope: created.envelope, passphrase: "bad-passphrase"))
        XCTAssertFalse(session.isUnlocked)
        XCTAssertEqual(session.consecutiveFailedUnlocks, 1)

        // Valid unlock resets failed counter and exposes active namespace + keyId
        try session.unlock(envelope: created.envelope, passphrase: passphrase)
        XCTAssertTrue(session.isUnlocked)
        XCTAssertEqual(session.consecutiveFailedUnlocks, 0)
        XCTAssertEqual(session.activeKeyId, Self.keyId)
        XCTAssertEqual(session.activeNamespace, Self.namespace)

        let secretPayload = Data("{\"title\":\"Seed Phrase\",\"secretOrBody\":\"abandon ability able about\"}".utf8)
        let sealed = try session.sealRecord(
            recordId: Self.recordId,
            revision: 1,
            plaintext: secretPayload,
            namespace: Self.namespace
        )
        XCTAssertEqual(sealed.keyId, Self.keyId)
        XCTAssertEqual(sealed.ivBase64Url.count, 16)
        XCTAssertEqual(budget.usedCount(namespace: Self.namespace, keyId: Self.keyId), 1)

        let opened = try session.openRecord(
            recordId: Self.recordId,
            revision: 1,
            keyId: sealed.keyId,
            ivBase64Url: sealed.ivBase64Url,
            ciphertextBase64Url: sealed.ciphertextBase64Url,
            namespace: Self.namespace
        )
        XCTAssertEqual(opened, secretPayload)

        // Mismatched revision AAD is rejected
        XCTAssertThrowsError(
            try session.openRecord(
                recordId: Self.recordId,
                revision: 2,
                keyId: sealed.keyId,
                ivBase64Url: sealed.ivBase64Url,
                ciphertextBase64Url: sealed.ciphertextBase64Url,
                namespace: Self.namespace
            )
        ) { error in
            XCTAssertEqual(error as? VaultCryptoError, .authenticationFailed)
        }

        // lock() zeroes in-memory DEK buffer, clears session metadata, notifies listeners, and bumps lockEpoch
        session.lock()
        XCTAssertFalse(session.isUnlocked)
        XCTAssertEqual(session.lockEpoch, 1)
        XCTAssertNil(session.activeKeyId)
        XCTAssertNil(session.activeNamespace)
        XCTAssertNil(session.activeEnvelope)
        XCTAssertEqual(lockedEpochsBox.snapshot(), [1])

        XCTAssertThrowsError(
            try session.sealRecord(
                recordId: Self.recordId,
                revision: 2,
                plaintext: secretPayload,
                namespace: Self.namespace
            )
        ) { error in
            XCTAssertEqual(error as? VaultCryptoError, .vaultLocked)
        }
        XCTAssertThrowsError(
            try session.openRecord(
                recordId: Self.recordId,
                revision: 1,
                keyId: sealed.keyId,
                ivBase64Url: sealed.ivBase64Url,
                ciphertextBase64Url: sealed.ciphertextBase64Url,
                namespace: Self.namespace
            )
        ) { error in
            XCTAssertEqual(error as? VaultCryptoError, .vaultLocked)
        }

        // VaultBackupArchiveCodec (.vaultlens.json) encrypted round-trip
        XCTAssertEqual(VaultBackupArchiveCodec.fileExtension, ".vaultlens.json")
        let vaultPolicy = try RecordPolicy(storage: .vault, egress: .never, sync: .never, version: 1)
        let timestamp = "2026-11-30T07:00:00.000Z"
        let metadata = try RecordMetadata(
            id: Self.recordId,
            profileId: Self.profileId,
            revision: 1,
            kind: .secret,
            policy: vaultPolicy,
            createdAt: timestamp,
            updatedAt: timestamp
        )
        let entry = try VaultPackageEntry(
            metadata: metadata,
            title: "Production Root Key",
            tags: ["ops", "vault"],
            capturedAt: timestamp,
            text: "root-secret-material-xyz-987"
        )
        let vaultPkg = try VaultPackage(version: 1, value: entry)

        let archivePassphrase = "backup-export-passphrase-!@#"
        let archiveJson = try VaultBackupArchiveCodec.encodeArchive(
            packages: [vaultPkg],
            passphrase: archivePassphrase,
            namespace: Self.namespace,
            exportedAt: timestamp
        )
        XCTAssertFalse(archiveJson.contains("root-secret-material-xyz-987"))
        XCTAssertFalse(archiveJson.contains("Production Root Key"))

        let reboundProfileId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"
        let restoredPackages = try VaultBackupArchiveCodec.decodeAndVerifyPackages(
            jsonString: archiveJson,
            passphrase: archivePassphrase,
            profileId: reboundProfileId
        )
        XCTAssertEqual(restoredPackages.count, 1)
        XCTAssertEqual(restoredPackages[0].value.title, "Production Root Key")
        XCTAssertEqual(restoredPackages[0].value.text, "root-secret-material-xyz-987")
        XCTAssertEqual(restoredPackages[0].value.tags, ["ops", "vault"])
        XCTAssertEqual(restoredPackages[0].value.metadata.profileId, reboundProfileId)

        XCTAssertThrowsError(
            try VaultBackupArchiveCodec.decodeAndVerifyPackages(
                jsonString: archiveJson,
                passphrase: "wrong-backup-passphrase"
            )
        ) { error in
            XCTAssertEqual(error as? VaultCryptoError, .authenticationFailed)
        }
    }

    // MARK: - 4. SyncWireCodec Key Order, Digest Determinism & SyncCrypto Double-Sealing / Vault Rejection

    func testSyncWireCodecCanonicalKeyOrderAndPolicyEpochZeroedDigest() throws {
        // 1. Parse golden cross-platform SyncOperationWire and verify byte-for-byte canonical serialization & digest
        let parsedGolden = try SyncWireCodec.parseOperation(Self.goldenSyncWire)
        let reserialized = SyncWireCodec.canonicalOperationJson(parsedGolden, zeroPolicyEpochForDigest: false)
        XCTAssertEqual(reserialized, Self.goldenSyncWire)
        XCTAssertEqual(SyncWireCodec.computeOperationDigest(parsedGolden), Self.goldenSyncDigest)
        XCTAssertEqual(try SyncWireCodec.computeOperationDigest(wireJson: Self.goldenSyncWire), Self.goldenSyncDigest)

        // Verify exact top-level, sealed, and sealed.identity key insertion order
        let expectedKeySequence = [
            "\"version\":",
            "\"operationId\":",
            "\"uid\":",
            "\"namespace\":",
            "\"tier\":",
            "\"deviceId\":",
            "\"generation\":",
            "\"policyEpoch\":",
            "\"recordId\":",
            "\"localRevision\":",
            "\"baseRevision\":",
            "\"targetRevision\":",
            "\"tombstone\":",
            "\"sealed\":",
            "\"identity\":",
            "\"iv\":",
            "\"ciphertext\":",
        ]
        var searchCursor = reserialized.startIndex
        for keyToken in expectedKeySequence {
            guard let found = reserialized.range(of: keyToken, range: searchCursor..<reserialized.endIndex) else {
                return XCTFail("Missing expected canonical key token \(keyToken) in order")
            }
            searchCursor = found.upperBound
        }

        let sealedIdentityJson = try XCTUnwrap(parsedGolden.sealed?.identity.canonicalJson())
        let expectedIdentityKeys = [
            "\"version\":",
            "\"purpose\":",
            "\"namespace\":",
            "\"tier\":",
            "\"id\":",
            "\"revision\":",
            "\"schemaVersion\":",
            "\"keyId\":",
            "\"manifestId\":",
            "\"chunkIndex\":",
            "\"chunkCount\":",
        ]
        var idCursor = sealedIdentityJson.startIndex
        for keyToken in expectedIdentityKeys {
            guard let found = sealedIdentityJson.range(of: keyToken, range: idCursor..<sealedIdentityJson.endIndex) else {
                return XCTFail("Missing expected identity key token \(keyToken) in order")
            }
            idCursor = found.upperBound
        }

        // Verify policyEpoch is zeroed in computeOperationDigest so differing local policyEpochs yield identical digests
        let opDifferentEpoch = try SyncOperationWire(
            version: parsedGolden.version,
            operationId: parsedGolden.operationId,
            uid: parsedGolden.uid,
            namespace: parsedGolden.namespace,
            tier: parsedGolden.tier,
            deviceId: parsedGolden.deviceId,
            generation: parsedGolden.generation,
            policyEpoch: 999,
            recordId: parsedGolden.recordId,
            localRevision: parsedGolden.localRevision,
            baseRevision: parsedGolden.baseRevision,
            targetRevision: parsedGolden.targetRevision,
            tombstone: parsedGolden.tombstone,
            sealed: parsedGolden.sealed
        )
        XCTAssertNotEqual(
            SyncWireCodec.canonicalOperationJson(parsedGolden, zeroPolicyEpochForDigest: false),
            SyncWireCodec.canonicalOperationJson(opDifferentEpoch, zeroPolicyEpochForDigest: false)
        )
        XCTAssertEqual(
            SyncWireCodec.canonicalOperationJson(parsedGolden, zeroPolicyEpochForDigest: true),
            SyncWireCodec.canonicalOperationJson(opDifferentEpoch, zeroPolicyEpochForDigest: true)
        )
        XCTAssertEqual(
            SyncWireCodec.computeOperationDigest(parsedGolden),
            SyncWireCodec.computeOperationDigest(opDifferentEpoch)
        )

        // Non-canonical key ordering must be rejected by SyncWireCodec.parseOperation
        let outOfOrderWire = Self.goldenSyncWire.replacingOccurrences(
            of: #"{"version":1,"operationId":"33333333-3333-4333-8333-333333333333""#,
            with: #"{"operationId":"33333333-3333-4333-8333-333333333333","version":1"#
        )
        XCTAssertThrowsError(try SyncWireCodec.parseOperation(outOfOrderWire)) { error in
            XCTAssertEqual((error as? SafeError)?.code, .invalidInput)
        }

        // Broker Base64 envelope round-trip
        let brokerEncoded = try SyncWireCodec.brokerEnvelope(parsedGolden)
        XCTAssertEqual(try SyncWireCodec.parseBrokerEnvelope(brokerEncoded), parsedGolden)

        // Decrypt golden WebCrypto SyncOperationWire payload
        let goldenEnv = try JSONDecoder().decode(KeyEnvelope.self, from: Data(Self.goldenEnvelopeJson.utf8))
        let goldenDek = try KeyEnvelopeCodec.unlock(envelope: goldenEnv, passphrase: "vault-passphrase-!@#")
        let goldenPlaintext = try SyncCrypto.openOperationData(
            parsedGolden,
            dek: goldenDek,
            expectedUid: Self.uid,
            expectedNamespace: Self.namespace,
            expectedKeyId: Self.keyId
        )
        XCTAssertEqual(
            String(decoding: goldenPlaintext, as: UTF8.self),
            #"{"metadata":{"id":"55555555-5555-4555-8555-555555555555"},"payload":{"title":"Synced Note"}}"#
        )
    }

    func testSyncCryptoDoubleSealsNormalRecordAndRejectsVaultRecordsWithPolicyDenied() throws {
        let created = try KeyEnvelopeCodec.create(
            passphrase: "normal-sync-passphrase",
            namespace: Self.namespace,
            keyId: Self.keyId
        )
        let syncKey = try UnlockedNormalSyncKey(
            profileId: Self.profileId,
            uid: Self.uid,
            namespace: Self.namespace,
            keyId: Self.keyId,
            envelope: created.envelope,
            dek: created.dek,
            accessMode: .writer
        )
        let budget = KeyUsageBudget()
        let timestamp = "2026-11-30T07:10:00.000Z"

        // 1. Double-seal an eligible Normal (CIPHERTEXT_OPT_IN) record and verify round-trip + outer header AAD binding
        let sealedOp = try SyncCrypto.sealRecord(
            .init(
                id: Self.recordId,
                profileId: Self.profileId,
                revision: 2,
                kind: .note,
                title: "Cross-Device Architecture Plan",
                markdownBody: "Double-bound inner EnvelopeIdentity AAD + outer SyncOperation AAD.",
                tags: ["sync", "crypto"],
                storageTier: .normal,
                egressPolicy: .ciphertextOnly,
                syncPolicy: .ciphertextOptIn,
                policyVersion: 1,
                state: .active,
                origin: .captured,
                createdAt: timestamp,
                updatedAt: timestamp
            ),
            uid: Self.uid,
            deviceId: Self.deviceId,
            generation: 3,
            policyEpoch: 7,
            baseRevision: Self.targetRevision,
            targetRevision: Self.nextRevision,
            operationId: Self.operationId,
            key: syncKey,
            keyUsageBudget: budget
        )

        XCTAssertEqual(budget.usedCount(namespace: Self.namespace, keyId: Self.keyId), 1)
        let wireJson = SyncWireCodec.canonicalOperationJson(sealedOp)
        XCTAssertFalse(wireJson.contains("Cross-Device Architecture Plan"))
        XCTAssertFalse(wireJson.contains("Double-bound inner EnvelopeIdentity"))

        let unsealedRecord = try SyncCrypto.openOperationRecord(
            sealedOp,
            dek: syncKey.dek,
            expectedUid: Self.uid,
            expectedNamespace: Self.namespace,
            expectedKeyId: Self.keyId,
            targetProfileId: Self.profileId
        )
        XCTAssertEqual(unsealedRecord.id, Self.recordId)
        XCTAssertEqual(unsealedRecord.revision, 2)
        XCTAssertEqual(unsealedRecord.title, "Cross-Device Architecture Plan")
        XCTAssertEqual(unsealedRecord.markdownBody, "Double-bound inner EnvelopeIdentity AAD + outer SyncOperation AAD.")
        XCTAssertEqual(unsealedRecord.tags, ["sync", "crypto"])
        XCTAssertEqual(unsealedRecord.storageTier, .normal)
        XCTAssertEqual(unsealedRecord.syncPolicy, .ciphertextOptIn)

        // Tampering with outer sync header (e.g., generation 3 -> 4) MUST fail AES-GCM authentication with .policyDenied
        let headerTamperedOp = try SyncOperationWire(
            version: sealedOp.version,
            operationId: sealedOp.operationId,
            uid: sealedOp.uid,
            namespace: sealedOp.namespace,
            tier: sealedOp.tier,
            deviceId: sealedOp.deviceId,
            generation: 4,
            policyEpoch: sealedOp.policyEpoch,
            recordId: sealedOp.recordId,
            localRevision: sealedOp.localRevision,
            baseRevision: sealedOp.baseRevision,
            targetRevision: sealedOp.targetRevision,
            tombstone: sealedOp.tombstone,
            sealed: sealedOp.sealed
        )
        XCTAssertThrowsError(
            try SyncCrypto.openOperationData(headerTamperedOp, dek: syncKey.dek)
        ) { error in
            XCTAssertEqual((error as? SafeError)?.code, .policyDenied)
        }

        // 2. Reject .vault records across sealRecord, assertVaultRecordNeverSynced, and openOperationData with .policyDenied
        XCTAssertThrowsError(
            try SyncCrypto.sealRecord(
                .init(
                    id: Self.recordId,
                    profileId: Self.profileId,
                    revision: 1,
                    kind: .note,
                    title: "Vault Only Note",
                    markdownBody: "Must never enter Cloud Sync",
                    storageTier: .vault,
                    egressPolicy: .never,
                    syncPolicy: .never,
                    policyVersion: 1,
                    createdAt: timestamp,
                    updatedAt: timestamp
                ),
                uid: Self.uid,
                deviceId: Self.deviceId,
                generation: 1,
                policyEpoch: 1,
                targetRevision: Self.targetRevision,
                operationId: Self.operationId,
                key: syncKey,
                keyUsageBudget: budget
            )
        ) { error in
            XCTAssertEqual((error as? SafeError)?.code, .policyDenied)
        }

        // Budget MUST NOT advance when .vault record is rejected before sealing
        XCTAssertEqual(budget.usedCount(namespace: Self.namespace, keyId: Self.keyId), 1)

        let dummyIv = Base64Url.encode(Data(repeating: 0x11, count: 12))
        let dummyCiphertext = Base64Url.encode(Data(repeating: 0x22, count: 32))
        XCTAssertThrowsError(
            try SyncCrypto.assertVaultRecordNeverSynced(
                .init(
                    id: Self.recordId,
                    profileId: Self.profileId,
                    revision: 1,
                    kind: .secret,
                    keyId: Self.keyId,
                    ivBase64Url: dummyIv,
                    ciphertextBase64Url: dummyCiphertext,
                    createdAt: timestamp,
                    updatedAt: timestamp
                )
            )
        ) { error in
            XCTAssertEqual((error as? SafeError)?.code, .policyDenied)
        }

        let vaultIdentityWire = try SyncSealedIdentityWire(
            version: 1,
            purpose: .sync,
            namespace: Self.namespace,
            tier: .vault,
            id: Self.recordId,
            revision: 1,
            schemaVersion: 1,
            keyId: Self.keyId
        )
        let vaultSealedBox = try SyncSealedBoxWire(
            identity: vaultIdentityWire,
            iv: dummyIv,
            ciphertext: dummyCiphertext
        )
        let vaultWireOp = try SyncOperationWire(
            version: 1,
            operationId: Self.operationId,
            uid: Self.uid,
            namespace: Self.namespace,
            tier: .vault,
            deviceId: Self.deviceId,
            generation: 1,
            policyEpoch: 1,
            recordId: Self.recordId,
            localRevision: 1,
            baseRevision: nil,
            targetRevision: Self.targetRevision,
            tombstone: false,
            sealed: vaultSealedBox
        )
        XCTAssertThrowsError(
            try SyncCrypto.openOperationData(vaultWireOp, dek: syncKey.dek)
        ) { error in
            XCTAssertEqual((error as? SafeError)?.code, .policyDenied)
        }
    }
}
