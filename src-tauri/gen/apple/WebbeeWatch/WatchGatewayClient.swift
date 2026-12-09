import Foundation

struct WatchChatReply {
    let text: String
    let conversationId: String?
}

enum WatchGatewayError: LocalizedError {
    case missingToken
    case invalidUrl
    case httpError(Int, String)
    case emptyAudio
    case emptyTranscript
    case timeout

    var errorDescription: String? {
        switch self {
        case .missingToken: return "Not signed in"
        case .invalidUrl: return "Invalid gateway URL"
        case .httpError(let code, let detail): return "HTTP \(code): \(detail)"
        case .emptyAudio: return "Audio recording was empty"
        case .emptyTranscript: return "No speech detected"
        case .timeout: return "Webbee took too long to respond"
        }
    }
}

/// Direct Imperal Auth Gateway client for Apple Watch (STT, Chat Turn + Live Poll, TTS).
/// Uses canonical `ios-watch` surface and automatic 401 JWT refresh retry.
final class WatchGatewayClient {
    private let session: URLSession

    init() {
        let config = URLSessionConfiguration.default
        config.timeoutIntervalForRequest = 45
        config.timeoutIntervalForResource = 90
        config.waitsForConnectivity = true
        self.session = URLSession(configuration: config)
    }

    private func normalizedBase(_ raw: String) -> String {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        let base = trimmed.isEmpty ? "https://auth.imperal.io" : trimmed
        return base.hasSuffix("/") ? String(base.dropLast()) : base
    }

    private func sendWithAuthRetry(
        buildRequest: (String) throws -> URLRequest,
        token: String,
        onRefreshToken: (@Sendable () async -> String?)?
    ) async throws -> (Data, URLResponse, String) {
        var activeToken = token
        var req = try buildRequest(activeToken)
        var (data, resp) = try await session.data(for: req)
        if let http = resp as? HTTPURLResponse, http.statusCode == 401,
           let refresher = onRefreshToken,
           let fresh = await refresher(),
           !fresh.isEmpty {
            activeToken = fresh
            req = try buildRequest(activeToken)
            (data, resp) = try await session.data(for: req)
        }
        return (data, resp, activeToken)
    }

    /// Uploads recorded M4A voice clip from file URL to `/v1/voice/stt`.
    func transcribeAudio(
        fileURL: URL,
        token: String,
        gatewayUrl: String,
        onRefreshToken: (@Sendable () async -> String?)? = nil
    ) async throws -> String {
        let audioData = try Data(contentsOf: fileURL)
        return try await transcribe(
            audioData: audioData,
            filename: fileURL.lastPathComponent.isEmpty ? "watch.m4a" : fileURL.lastPathComponent,
            mimeType: "audio/mp4",
            token: token,
            gatewayUrl: gatewayUrl,
            onRefreshToken: onRefreshToken
        )
    }

    /// Uploads recorded audio bytes to `/v1/voice/stt` and returns recognized text.
    func transcribe(
        audioData: Data,
        filename: String = "watch.m4a",
        mimeType: String = "audio/mp4",
        token: String,
        gatewayUrl: String,
        onRefreshToken: (@Sendable () async -> String?)? = nil
    ) async throws -> String {
        guard !token.isEmpty else { throw WatchGatewayError.missingToken }
        guard !audioData.isEmpty else { throw WatchGatewayError.emptyAudio }
        guard let url = URL(string: "\(normalizedBase(gatewayUrl))/v1/voice/stt") else {
            throw WatchGatewayError.invalidUrl
        }

        let boundary = "WebbeeWatch-\(UUID().uuidString)"
        var body = Data()
        body.append("--\(boundary)\r\n".data(using: .utf8)!)
        body.append("Content-Disposition: form-data; name=\"audio\"; filename=\"\(filename)\"\r\n".data(using: .utf8)!)
        body.append("Content-Type: \(mimeType)\r\n\r\n".data(using: .utf8)!)
        body.append(audioData)
        body.append("\r\n--\(boundary)--\r\n".data(using: .utf8)!)

        let (data, resp, _) = try await sendWithAuthRetry(
            buildRequest: { tok in
                var req = URLRequest(url: url)
                req.httpMethod = "POST"
                req.setValue("Bearer \(tok)", forHTTPHeaderField: "Authorization")
                req.setValue("multipart/form-data; boundary=\(boundary)", forHTTPHeaderField: "Content-Type")
                req.setValue("application/json", forHTTPHeaderField: "Accept")
                req.httpBody = body
                return req
            },
            token: token,
            onRefreshToken: onRefreshToken
        )
        try ensureSuccess(resp, data)

        let json = (try? JSONSerialization.jsonObject(with: data) as? [String: Any]) ?? [:]
        let text = ((json["text"] as? String) ?? (json["transcript"] as? String) ?? "")
            .trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty else { throw WatchGatewayError.emptyTranscript }
        return text
    }

    /// Sends a user message to `/v1/chat/send` (surface=`ios-watch`) and polls `/v1/chat/turn/{id}/live`.
    func sendAndAwaitReply(
        text: String,
        conversationId: String?,
        token: String,
        gatewayUrl: String,
        onRefreshToken: (@Sendable () async -> String?)? = nil,
        onPartialUpdate: (@Sendable (String) -> Void)? = nil
    ) async throws -> WatchChatReply {
        guard !token.isEmpty else { throw WatchGatewayError.missingToken }
        let base = normalizedBase(gatewayUrl)
        guard let sendUrl = URL(string: "\(base)/v1/chat/send") else {
            throw WatchGatewayError.invalidUrl
        }

        var payload: [String: Any] = [
            "text": text,
            "surface": "ios-watch",
        ]
        if let cid = conversationId?.trimmingCharacters(in: .whitespacesAndNewlines), !cid.isEmpty {
            payload["conversation_id"] = cid
        }

        let (data, resp, activeToken) = try await sendWithAuthRetry(
            buildRequest: { tok in
                var req = URLRequest(url: sendUrl)
                req.httpMethod = "POST"
                req.setValue("Bearer \(tok)", forHTTPHeaderField: "Authorization")
                req.setValue("application/json", forHTTPHeaderField: "Content-Type")
                req.setValue("application/json", forHTTPHeaderField: "Accept")
                req.httpBody = try JSONSerialization.data(withJSONObject: payload)
                return req
            },
            token: token,
            onRefreshToken: onRefreshToken
        )
        try ensureSuccess(resp, data)

        let json = (try? JSONSerialization.jsonObject(with: data) as? [String: Any]) ?? [:]
        let nextConversationId = (json["conversation_id"] as? String) ?? conversationId

        if let directReply = (json["reply"] as? String ?? json["content"] as? String ?? json["text"] as? String)?
            .trimmingCharacters(in: .whitespacesAndNewlines),
           !directReply.isEmpty,
           (json["assistant_message_id"] as? String) == nil {
            return WatchChatReply(text: directReply, conversationId: nextConversationId)
        }

        guard let assistantMsgId = json["assistant_message_id"] as? String, !assistantMsgId.isEmpty else {
            throw WatchGatewayError.httpError(500, "Missing assistant_message_id")
        }

        var cursor = "0-0"
        var accumulated = ""
        var pollToken = activeToken
        let deadline = Date().addingTimeInterval(90)

        while Date() < deadline {
            try Task.checkCancellation()
            guard let pollUrl = URL(
                string: "\(base)/v1/chat/turn/\(assistantMsgId)/live?after=\(cursor)"
            ) else {
                throw WatchGatewayError.invalidUrl
            }

            let (pollData, pollResp, nextTok) = try await sendWithAuthRetry(
                buildRequest: { tok in
                    var pollReq = URLRequest(url: pollUrl)
                    pollReq.httpMethod = "GET"
                    pollReq.setValue("Bearer \(tok)", forHTTPHeaderField: "Authorization")
                    pollReq.setValue("application/json", forHTTPHeaderField: "Accept")
                    return pollReq
                },
                token: pollToken,
                onRefreshToken: onRefreshToken
            )
            pollToken = nextTok
            try ensureSuccess(pollResp, pollData)

            let pollJson = (try? JSONSerialization.jsonObject(with: pollData) as? [String: Any]) ?? [:]
            if let nextCursor = pollJson["cursor"] as? String, !nextCursor.isEmpty {
                cursor = nextCursor
            }
            if let fullText = (pollJson["text"] as? String ?? pollJson["content"] as? String), !fullText.isEmpty {
                accumulated = fullText
                onPartialUpdate?(accumulated)
            } else if let delta = pollJson["delta"] as? String, !delta.isEmpty {
                accumulated += delta
                onPartialUpdate?(accumulated)
            }

            if let err = pollJson["error"] as? String, !err.isEmpty {
                throw WatchGatewayError.httpError(500, err)
            }
            if (pollJson["done"] as? Bool) == true {
                let finalText = accumulated.trimmingCharacters(in: .whitespacesAndNewlines)
                return WatchChatReply(text: finalText, conversationId: nextConversationId)
            }

            try await Task.sleep(nanoseconds: 550_000_000)
        }

        throw WatchGatewayError.timeout
    }

    /// Synthesizes assistant reply via `/v1/voice/speak` and returns raw audio bytes.
    func speakText(
        text: String,
        token: String,
        gatewayUrl: String,
        onRefreshToken: (@Sendable () async -> String?)? = nil
    ) async throws -> Data {
        guard !token.isEmpty else { throw WatchGatewayError.missingToken }
        guard let url = URL(string: "\(normalizedBase(gatewayUrl))/v1/voice/speak") else {
            throw WatchGatewayError.invalidUrl
        }

        let spokenText = text.count > 1200 ? String(text.prefix(1200)) : text
        let (data, resp, _) = try await sendWithAuthRetry(
            buildRequest: { tok in
                var req = URLRequest(url: url)
                req.httpMethod = "POST"
                req.setValue("Bearer \(tok)", forHTTPHeaderField: "Authorization")
                req.setValue("application/json", forHTTPHeaderField: "Content-Type")
                req.httpBody = try JSONSerialization.data(withJSONObject: ["text": spokenText])
                return req
            },
            token: token,
            onRefreshToken: onRefreshToken
        )
        try ensureSuccess(resp, data)
        return data
    }

    private func ensureSuccess(_ response: URLResponse, _ data: Data) throws {
        guard let http = response as? HTTPURLResponse else { return }
        guard (200...299).contains(http.statusCode) else {
            var detail = HTTPURLResponse.localizedString(forStatusCode: http.statusCode)
            if let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
               let msg = (obj["detail"] as? String) ?? (obj["error"] as? String) ?? (obj["message"] as? String) {
                detail = msg
            }
            throw WatchGatewayError.httpError(http.statusCode, detail)
        }
    }
}
