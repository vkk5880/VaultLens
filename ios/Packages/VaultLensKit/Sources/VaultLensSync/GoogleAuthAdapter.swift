import FirebaseAuth
import FirebaseCore
import Foundation
import GoogleSignIn
import UIKit
import VaultLensContracts
import VaultLensPolicy

/// Protocol abstracting Google + Firebase Authentication for Cloud Sync so unit tests can inject deterministic auth.
public protocol SyncAuthProviding: Sendable {
    @MainActor
    func signInWithGoogle(presentingViewController: UIViewController) async throws -> SignedInAccount
    func currentAccount() -> SignedInAccount?
    func handleOpenUrl(_ url: URL) -> Bool
    func signOut() throws
}

/// Live Google Sign-In (`GoogleSignIn` 10.1.0) + Firebase Authentication (`FirebaseAuth` 13.2.0) adapter.
///
/// Inert bootstrap invariant: never touches `Auth.auth()` when `FirebaseApp.app() == nil`,
/// allowing safe cold-boot instantiation before Firebase is configured and clean unit-test isolation.
public final class GoogleAuthAdapter: SyncAuthProviding, @unchecked Sendable {
    public let broker: NetworkAdmissionBroker?
    public let accountScope: AccountScope?

    public init(
        broker: NetworkAdmissionBroker? = nil,
        accountScope: AccountScope? = nil
    ) {
        self.broker = broker
        self.accountScope = accountScope
    }

    @MainActor
    public func signInWithGoogle(presentingViewController: UIViewController) async throws -> SignedInAccount {
        if let broker {
            let context = try broker.epochStore.makeOperationContext(purpose: .sync)
            let request = EffectRequest(
                kind: .cloudSync,
                context: context,
                recordPolicies: [],
                vaultActive: false,
                humanConfirmed: true,
                payloadBytes: 0
            )
            let permit = try broker.acquirePermit(request)
            defer { broker.releasePermit(permit) }

            let account = try await performGoogleSignIn(presentingViewController: presentingViewController)
            try broker.verifyActive(permit)
            return account
        }

        return try await performGoogleSignIn(presentingViewController: presentingViewController)
    }

    public func currentAccount() -> SignedInAccount? {
        guard FirebaseApp.app() != nil else {
            return nil
        }
        guard let user = Auth.auth().currentUser, !user.isAnonymous else {
            return nil
        }
        guard let googleProfile = user.providerData.first(where: { $0.providerID == AccountScope.googleProviderId }) else {
            return nil
        }

        let account = SignedInAccount(
            uid: user.uid,
            email: user.email ?? googleProfile.email,
            displayName: user.displayName ?? googleProfile.displayName,
            photoUrl: (user.photoURL ?? googleProfile.photoURL)?.absoluteString,
            providerId: AccountScope.googleProviderId
        )
        return account.isEligibleGoogleAccount ? account : nil
    }

    public func handleOpenUrl(_ url: URL) -> Bool {
        GIDSignIn.sharedInstance.handle(url)
    }

    public func signOut() throws {
        GIDSignIn.sharedInstance.signOut()
        if FirebaseApp.app() != nil {
            do {
                try Auth.auth().signOut()
            } catch {
                throw SafeError.of(.internalError, message: "Firebase Auth sign-out failed")
            }
        }
        if let accountScope {
            _ = try accountScope.signOut()
        }
    }

    // MARK: - Private Interactive Sign-In Implementation

    private struct GoogleTokenMaterial: Sendable {
        let idToken: String
        let accessToken: String
        let fallbackEmail: String?
        let fallbackDisplayName: String?
        let fallbackPhotoUrl: String?
    }

    @MainActor
    private func performGoogleSignIn(presentingViewController: UIViewController) async throws -> SignedInAccount {
        guard let app = FirebaseApp.app() else {
            throw SafeError.of(.capabilityUnavailable, message: "FirebaseApp is not configured")
        }
        guard let clientID = app.options.clientID?.trimmingCharacters(in: .whitespacesAndNewlines),
              !clientID.isEmpty else {
            throw SafeError.of(.capabilityUnavailable, message: "FirebaseOptions clientID is missing")
        }

        GIDSignIn.sharedInstance.configuration = GIDConfiguration(clientID: clientID)

        let tokenMaterial: GoogleTokenMaterial = try await withCheckedThrowingContinuation { continuation in
            GIDSignIn.sharedInstance.signIn(withPresenting: presentingViewController) { signInResult, error in
                if let error {
                    continuation.resume(throwing: Self.mapSignInError(error))
                    return
                }
                guard let user = signInResult?.user,
                      let idToken = user.idToken?.tokenString,
                      !idToken.isEmpty else {
                    continuation.resume(
                        throwing: SafeError.of(.policyDenied, message: "Google Sign-In did not return a valid ID token")
                    )
                    return
                }
                let accessToken = user.accessToken.tokenString
                let material = GoogleTokenMaterial(
                    idToken: idToken,
                    accessToken: accessToken,
                    fallbackEmail: user.profile?.email,
                    fallbackDisplayName: user.profile?.name,
                    fallbackPhotoUrl: user.profile?.imageURL(withDimension: 128)?.absoluteString
                )
                continuation.resume(returning: material)
            }
        }

        let credential = GoogleAuthProvider.credential(
            withIDToken: tokenMaterial.idToken,
            accessToken: tokenMaterial.accessToken
        )

        let authResult: AuthDataResult
        do {
            authResult = try await Auth.auth().signIn(with: credential)
        } catch let nsError as NSError {
            throw Self.mapFirebaseAuthError(nsError)
        }

        let firebaseUser = authResult.user
        let hasGoogleProvider = firebaseUser.providerData.contains(where: {
            $0.providerID == AccountScope.googleProviderId
        })
        guard !firebaseUser.isAnonymous && hasGoogleProvider else {
            try? Auth.auth().signOut()
            throw SafeError.of(
                .policyDenied,
                message: "Cloud Sync requires a verified non-anonymous Google identity"
            )
        }

        let googleProviderInfo = firebaseUser.providerData.first(where: {
            $0.providerID == AccountScope.googleProviderId
        })
        let account = SignedInAccount(
            uid: firebaseUser.uid,
            email: firebaseUser.email ?? googleProviderInfo?.email ?? tokenMaterial.fallbackEmail,
            displayName: firebaseUser.displayName ?? googleProviderInfo?.displayName ?? tokenMaterial.fallbackDisplayName,
            photoUrl: (firebaseUser.photoURL ?? googleProviderInfo?.photoURL)?.absoluteString ?? tokenMaterial.fallbackPhotoUrl,
            providerId: AccountScope.googleProviderId
        )

        try AccountScope.validateEligibleAccount(account, isAnonymous: firebaseUser.isAnonymous)
        if let accountScope {
            _ = try accountScope.onAuthenticated(account, isAnonymous: firebaseUser.isAnonymous)
        }
        return account
    }

    private static func mapSignInError(_ error: Error) -> SafeError {
        let nsError = error as NSError
        // kGIDSignInErrorDomain ("com.google.GIDSignIn") code -5 is kGIDSignInErrorCanceled.
        if nsError.domain == "com.google.GIDSignIn" && nsError.code == -5 {
            return SafeError.of(.cancelled, message: "User cancelled Google Sign-In")
        }
        if nsError.domain == NSURLErrorDomain && nsError.code == NSURLErrorCancelled {
            return SafeError.of(.cancelled, message: "Google Sign-In request cancelled")
        }
        if nsError.domain == NSURLErrorDomain && nsError.code == NSURLErrorTimedOut {
            return SafeError.of(.timeout, message: "Google Sign-In timed out")
        }
        return SafeError.of(.capabilityUnavailable, message: "Google Sign-In failed")
    }

    private static func mapFirebaseAuthError(_ nsError: NSError) -> SafeError {
        // Standard FIRAuthErrorCode integer values under FIRAuthErrorDomain.
        switch nsError.code {
        case 17012, 17025: // accountExistsWithDifferentCredential, credentialAlreadyInUse
            return SafeError.of(.conflict, message: "Firebase account credential collision")
        case 17020: // networkError
            return SafeError.of(.timeout, message: "Network error during Firebase authentication")
        case 17010: // tooManyRequests
            return SafeError.of(.quota, message: "Firebase Auth rate limit reached")
        case 17004, 17005, 17006: // invalidCredential, userDisabled, operationNotAllowed
            return SafeError.of(.policyDenied, message: "Firebase Auth rejected Google credential")
        default:
            return SafeError.of(.capabilityUnavailable, message: "Firebase authentication failed")
        }
    }
}
