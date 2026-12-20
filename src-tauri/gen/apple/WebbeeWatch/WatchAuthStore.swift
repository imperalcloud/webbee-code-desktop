import Combine
import CryptoKit
import Foundation
import Security
import WatchConnectivity

/// Manages independent Imperal auth credentials on Apple Watch via PKCE device-code pairing
/// (`client_kind="watch"`, `surface="watch"`) + watchOS Keychain.
/// Never copies iPhone `access_token` / `refresh_token`; approves pairing via paired iPhone
/// (`POST /v1/auth/cli/device/approve`) and obtains its own `watch_...` session from `/v1/auth/cli/device/token`.
@MainActor
final class WatchAuthStore: NSObject, ObservableObject, WCSessionDelegate {
    static let defaultGatewayUrl = "https://auth.imperal.io"
    private static let terminalRefreshCodes: [String] = [
        "invalid_grant",
        "revoked",
        "reuse_detected",
        "session_revoked",
        "token_revoked",
        "rotated_reuse_detected",
        "user_inactive",
        "invalid_refresh_token",
    ]

    @Published var accessToken: String = ""
    @Published var refreshToken: String = ""
    @Published var gatewayUrl: String = WatchAuthStore.defaultGatewayUrl

    var normalizedGatewayUrl: String {
        let trimmed = gatewayUrl.trimmingCharacters(in: .whitespacesAndNewlines)
        let base = trimmed.isEmpty ? Self.defaultGatewayUrl : trimmed
        return base.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
    }
    @Published var language: String = Locale.preferredLanguages.first?.lowercased().hasPrefix("ru") == true ? "ru" : "en"
    @Published var userEmail: String = ""
    @Published var isPhoneReachable: Bool = false
    @Published var isSyncing: Bool = false
    @Published var pairingUserCode: String? = nil
    @Published var lastSyncError: String? = nil

    var isAuthenticated: Bool {
        !accessToken.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            || !refreshToken.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    var isRu: Bool {
        language.lowercased().hasPrefix("ru")
    }

    private let keychainService = "io.imperal.webbee.watch"
    private let tokenAccount = "access_token"
    private let refreshTokenAccount = "refresh_token"
    private let defaultsGatewayKey = "webbee_watch_gateway_url"
    private let defaultsLangKey = "webbee_watch_language"
    private let defaultsEmailKey = "webbee_watch_email"
    private let defaultsDeviceIdKey = "webbee_watch_device_id"
    private var inFlightRefresh: Task<String?, Never>?
    private var pairingTask: Task<Void, Never>?

    var deviceId: String {
        if let existing = UserDefaults.standard.string(forKey: defaultsDeviceIdKey),
           !existing.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            return existing
        }
        let fresh = "watch-\(UUID().uuidString.lowercased())"
        UserDefaults.standard.set(fresh, forKey: defaultsDeviceIdKey)
        return fresh
    }

    override init() {
        super.init()
        loadPersistedState()
        activateSession()
    }

    func activateSession() {
        guard WCSession.isSupported() else { return }
        let session = WCSession.default
        session.delegate = self
        session.activate()
    }

    /// Starts independent PKCE device-code pairing (`client_kind="watch"`, `surface="watch"`).
    /// If the paired iPhone is reachable, asks iPhone to call `POST /v1/auth/cli/device/approve`
    /// with the Watch's `user_code` so the Watch receives its own independent `watch_...` session.
    func startWatchPairing() {
        if WCSession.isSupported() {
            let session = WCSession.default
            if session.activationState != .activated {
                session.activate()
            }
            let cachedCtx = session.receivedApplicationContext
            if !cachedCtx.isEmpty {
                applyConfigPayload(cachedCtx)
            }
        }

        pairingTask?.cancel()
        isSyncing = true
        lastSyncError = nil
        pairingUserCode = nil

        pairingTask = Task { @MainActor [weak self] in
            guard let self else { return }
            defer {
                self.isSyncing = false
                self.pairingTask = nil
            }
            await self.runWatchPairingFlow()
        }
    }

    /// Compatibility entry point invoked by WatchRootView / WCSession activation.
    func requestSyncFromPhone() {
        startWatchPairing()
    }

    private func runWatchPairingFlow() async {
        let base = normalizedGatewayUrl
        guard let authorizeUrl = URL(string: "\(base)/v1/auth/cli/device/authorize"),
              let tokenUrl = URL(string: "\(base)/v1/auth/cli/device/token") else {
            lastSyncError = isRu ? "Неверный адрес шлюза" : "Invalid gateway URL"
            return
        }

        let codeVerifier = Self.generatePkceVerifier()
        let codeChallenge = Self.pkceS256Challenge(verifier: codeVerifier)
        let devId = deviceId

        var authReq = URLRequest(url: authorizeUrl)
        authReq.httpMethod = "POST"
        authReq.timeoutInterval = 20
        authReq.setValue("application/json", forHTTPHeaderField: "Content-Type")
        authReq.setValue("application/json", forHTTPHeaderField: "Accept")
        authReq.setValue("watch", forHTTPHeaderField: "X-Imperal-Surface")
        authReq.setValue(devId, forHTTPHeaderField: "X-Imperal-Device-Id")
        let authorizePayload: [String: Any] = [
            "client_kind": "watch",
            "surface": "watch",
            "device_id": devId,
            "code_challenge": codeChallenge,
            "code_challenge_method": "S256",
        ]
        authReq.httpBody = try? JSONSerialization.data(withJSONObject: authorizePayload)

        let authJson: [String: Any]
        do {
            let (data, resp) = try await URLSession.shared.data(for: authReq)
            guard let http = resp as? HTTPURLResponse, (200...299).contains(http.statusCode),
                  let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else {
                let code = (resp as? HTTPURLResponse)?.statusCode ?? 0
                lastSyncError = isRu ? "Ошибка pairing (HTTP \(code))" : "Pairing failed (HTTP \(code))"
                return
            }
            authJson = obj
        } catch {
            lastSyncError = error.localizedDescription
            return
        }

        guard let deviceCode = (authJson["device_code"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines),
              !deviceCode.isEmpty,
              let userCode = (authJson["user_code"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines),
              !userCode.isEmpty else {
            lastSyncError = isRu ? "Некорректный ответ pairing" : "Invalid pairing response"
            return
        }

        let requestId = (authJson["request_id"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines)
        let pollIntervalSecs = max(2.0, (authJson["interval"] as? Double) ?? Double(authJson["interval"] as? Int ?? 3))
        let expiresInSecs = max(30.0, (authJson["expires_in"] as? Double) ?? Double(authJson["expires_in"] as? Int ?? 300))

        pairingUserCode = userCode
        requestPhoneApproval(userCode: userCode, requestId: requestId)

        let deadline = Date().addingTimeInterval(expiresInSecs)
        var currentInterval = pollIntervalSecs
        while Date() < deadline && !Task.isCancelled {
            try? await Task.sleep(nanoseconds: UInt64(currentInterval * 1_000_000_000))
            if Task.isCancelled { return }

            var tokReq = URLRequest(url: tokenUrl)
            tokReq.httpMethod = "POST"
            tokReq.timeoutInterval = 20
            tokReq.setValue("application/json", forHTTPHeaderField: "Content-Type")
            tokReq.setValue("application/json", forHTTPHeaderField: "Accept")
            tokReq.setValue("watch", forHTTPHeaderField: "X-Imperal-Surface")
            tokReq.setValue(devId, forHTTPHeaderField: "X-Imperal-Device-Id")
            let tokBody: [String: Any] = [
                "device_code": deviceCode,
                "code_verifier": codeVerifier,
                "device_id": devId,
            ]
            tokReq.httpBody = try? JSONSerialization.data(withJSONObject: tokBody)

            guard let (data, resp) = try? await URLSession.shared.data(for: tokReq),
                  let http = resp as? HTTPURLResponse else {
                continue
            }

            let json = (try? JSONSerialization.jsonObject(with: data) as? [String: Any]) ?? [:]
            if (200...299).contains(http.statusCode),
               let newAccess = (json["access_token"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines),
               !newAccess.isEmpty {
                accessToken = newAccess
                saveKeychainValue(newAccess, account: tokenAccount)
                if let newRefresh = (json["refresh_token"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines),
                   !newRefresh.isEmpty {
                    refreshToken = newRefresh
                    saveKeychainValue(newRefresh, account: refreshTokenAccount)
                }
                if let email = json["email"] as? String, !email.isEmpty {
                    userEmail = email
                    UserDefaults.standard.set(email, forKey: defaultsEmailKey)
                }
                pairingUserCode = nil
                lastSyncError = nil
                return
            }

            let errCode = ((json["error"] as? String) ?? (json["detail"] as? String) ?? "").lowercased()
            if errCode.contains("slow_down") {
                currentInterval = min(currentInterval + 2.0, 10.0)
                continue
            }
            if errCode.contains("authorization_pending") || errCode.contains("pending") || http.statusCode == 428 {
                continue
            }
            if errCode.contains("expired") || errCode.contains("denied") {
                pairingUserCode = nil
                lastSyncError = isRu ? "Код pairing истёк или отклонён" : "Pairing code expired or denied"
                return
            }
        }

        if !isAuthenticated {
            pairingUserCode = nil
            lastSyncError = isRu ? "Подтверди код на iPhone" : "Approve pairing on iPhone"
        }
    }

    private func requestPhoneApproval(userCode: String, requestId: String?) {
        guard WCSession.isSupported() else { return }
        let session = WCSession.default
        guard session.isReachable else { return }
        var msg: [String: Any] = [
            "action": "approveWatchPairing",
            "user_code": userCode,
        ]
        if let rid = requestId, !rid.isEmpty {
            msg["request_id"] = rid
        }
        session.sendMessage(msg) { [weak self] reply in
            Task { @MainActor in
                self?.applyConfigPayload(reply)
                if (reply["ok"] as? Bool) == false,
                   let err = reply["error"] as? String,
                   err == "phone_not_signed_in" {
                    self?.lastSyncError = self?.isRu == true
                        ? "Сначала войди в аккаунт на iPhone"
                        : "Sign in on Webbee Mobile iPhone first"
                }
            }
        } errorHandler: { _ in
            // User can still approve via the displayed user_code in Webbee Mobile / panel
        }
    }

    private static func generatePkceVerifier() -> String {
        var bytes = [UInt8](repeating: 0, count: 32)
        _ = SecRandomCopyBytes(kSecRandomDefault, bytes.count, &bytes)
        return base64UrlNoPad(Data(bytes))
    }

    private static func pkceS256Challenge(verifier: String) -> String {
        let digest = SHA256.hash(data: Data(verifier.utf8))
        return base64UrlNoPad(Data(digest))
    }

    private static func base64UrlNoPad(_ data: Data) -> String {
        data.base64EncodedString()
            .replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "=", with: "")
    }

    private static func isTerminalRefreshResponse(status: Int, data: Data) -> Bool {
        guard status == 400 || status == 401 || status == 403 else { return false }
        let body = (String(data: data, encoding: .utf8) ?? "").lowercased()
        return terminalRefreshCodes.contains { body.contains($0) }
    }

    /// Returns true if the JWT `exp` claim is missing or expires within `leewaySeconds`.
    func isAccessTokenExpiredOrExpiring(leewaySeconds: TimeInterval = 45) -> Bool {
        let tok = accessToken.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !tok.isEmpty else { return true }
        let parts = tok.split(separator: ".")
        guard parts.count == 3 else { return false }
        var b64 = String(parts[1])
            .replacingOccurrences(of: "-", with: "+")
            .replacingOccurrences(of: "_", with: "/")
        while b64.count % 4 != 0 { b64.append("=") }
        guard let data = Data(base64Encoded: b64),
              let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let exp = (json["exp"] as? Double) ?? (json["exp"] as? Int).map(Double.init) else {
            return false
        }
        return Date().timeIntervalSince1970 + leewaySeconds >= exp
    }

    /// Ensures a fresh access token, refreshing via `/v1/auth/refresh` using Watch's own `watch_...` refresh_token + `device_id`.
    /// Never clears stored credentials on transient network/5xx/429 failures and never copies tokens from iPhone.
    func ensureFreshAccessToken(force: Bool = false) async -> String? {
        if !force && !accessToken.isEmpty && !isAccessTokenExpiredOrExpiring() {
            return accessToken
        }
        if let existing = inFlightRefresh {
            return await existing.value
        }

        let task = Task<String?, Never> { [weak self] in
            guard let self else { return nil }
            let rt = self.refreshToken.trimmingCharacters(in: .whitespacesAndNewlines)
            if !rt.isEmpty {
                let cleanBase = self.normalizedGatewayUrl
                let devId = self.deviceId
                if let url = URL(string: "\(cleanBase)/v1/auth/refresh") {
                    var req = URLRequest(url: url)
                    req.httpMethod = "POST"
                    req.setValue("application/json", forHTTPHeaderField: "Content-Type")
                    req.setValue("application/json", forHTTPHeaderField: "Accept")
                    req.setValue("watch", forHTTPHeaderField: "X-Imperal-Surface")
                    req.setValue(devId, forHTTPHeaderField: "X-Imperal-Device-Id")
                    req.httpBody = try? JSONSerialization.data(withJSONObject: [
                        "refresh_token": rt,
                        "device_id": devId,
                    ])
                    if let (data, resp) = try? await URLSession.shared.data(for: req),
                       let http = resp as? HTTPURLResponse {
                        if (200...299).contains(http.statusCode),
                           let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
                           let newAccess = (json["access_token"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines),
                           !newAccess.isEmpty {
                            self.accessToken = newAccess
                            self.saveKeychainValue(newAccess, account: self.tokenAccount)
                            if let newRefresh = (json["refresh_token"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines),
                               !newRefresh.isEmpty {
                                self.refreshToken = newRefresh
                                self.saveKeychainValue(newRefresh, account: self.refreshTokenAccount)
                            }
                            self.lastSyncError = nil
                            return newAccess
                        }
                        if Self.isTerminalRefreshResponse(status: http.statusCode, data: data) {
                            self.clearLocalCredentials()
                            return nil
                        }
                    }
                }
            }
            return self.accessToken.isEmpty ? nil : self.accessToken
        }

        inFlightRefresh = task
        let result = await task.value
        inFlightRefresh = nil
        return result
    }

    private func clearLocalCredentials() {
        accessToken = ""
        refreshToken = ""
        saveKeychainValue("", account: tokenAccount)
        saveKeychainValue("", account: refreshTokenAccount)
    }

    /// Applies ONLY non-secret runtime settings from WatchConnectivity (never tokens).
    private func applyConfigPayload(_ payload: [String: Any]) {
        if let gw = payload["gateway_url"] as? String {
            let trimmed = gw.trimmingCharacters(in: .whitespacesAndNewlines)
            if !trimmed.isEmpty {
                gatewayUrl = trimmed
                UserDefaults.standard.set(trimmed, forKey: defaultsGatewayKey)
            }
        }
        if let lang = payload["language"] as? String {
            let trimmed = lang.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
            if trimmed == "ru" || trimmed == "en" {
                language = trimmed
                UserDefaults.standard.set(trimmed, forKey: defaultsLangKey)
            }
        }
        if let email = payload["email"] as? String, !email.isEmpty {
            userEmail = email
            UserDefaults.standard.set(email, forKey: defaultsEmailKey)
        }
    }

    private func loadPersistedState() {
        accessToken = readKeychainValue(account: tokenAccount) ?? ""
        refreshToken = readKeychainValue(account: refreshTokenAccount) ?? ""
        if let gw = UserDefaults.standard.string(forKey: defaultsGatewayKey), !gw.isEmpty {
            gatewayUrl = gw
        }
        if let lang = UserDefaults.standard.string(forKey: defaultsLangKey), !lang.isEmpty {
            language = lang
        }
        if let email = UserDefaults.standard.string(forKey: defaultsEmailKey) {
            userEmail = email
        }
    }

    private func saveKeychainValue(_ value: String, account: String) {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: keychainService,
            kSecAttrAccount as String: account,
        ]
        SecItemDelete(query as CFDictionary)
        guard !value.isEmpty, let data = value.data(using: .utf8) else { return }
        var insert = query
        insert[kSecValueData as String] = data
        insert[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlock
        SecItemAdd(insert as CFDictionary, nil)
    }

    private func readKeychainValue(account: String) -> String? {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: keychainService,
            kSecAttrAccount as String: account,
            kSecReturnData as String: true,
            kSecMatchLimit as String: kSecMatchLimitOne,
        ]
        var item: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &item)
        guard status == errSecSuccess, let data = item as? Data else { return nil }
        return String(data: data, encoding: .utf8)
    }

    // MARK: - WCSessionDelegate

    nonisolated func session(
        _ session: WCSession,
        activationDidCompleteWith activationState: WCSessionActivationState,
        error: Error?
    ) {
        Task { @MainActor [weak self] in
            guard let self else { return }
            self.isPhoneReachable = session.isReachable
            let cachedCtx = session.receivedApplicationContext
            if !cachedCtx.isEmpty {
                self.applyConfigPayload(cachedCtx)
            }
            if !self.isAuthenticated && session.isReachable && !self.isSyncing {
                self.startWatchPairing()
            }
        }
    }

    nonisolated func sessionReachabilityDidChange(_ session: WCSession) {
        Task { @MainActor [weak self] in
            guard let self else { return }
            self.isPhoneReachable = session.isReachable
            if session.isReachable && !self.isAuthenticated && !self.isSyncing {
                self.startWatchPairing()
            }
        }
    }

    nonisolated func session(_ session: WCSession, didReceiveApplicationContext applicationContext: [String: Any]) {
        Task { @MainActor [weak self] in
            self?.applyConfigPayload(applicationContext)
        }
    }

    nonisolated func session(_ session: WCSession, didReceiveMessage message: [String: Any]) {
        Task { @MainActor [weak self] in
            self?.applyConfigPayload(message)
        }
    }
}
