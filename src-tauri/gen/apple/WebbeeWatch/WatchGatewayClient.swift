import Foundation

struct WatchChatReply {
    let text: String
    let conversationId: String?
    let assistantMessageId: String?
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
/// Single request path on Apple Watch: obtains tokens exclusively from `WatchAuthStore`,
/// attaches Bearer headers in ONE place (`authorizedRequest`), and performs automatic 401 refresh retry.
final class WatchGatewayClient {
    private let session: URLSession
    private let authStore: WatchAuthStore

    init(authStore: WatchAuthStore) {
        self.authStore = authStore
        let config = URLSessionConfiguration.default
        config.timeoutIntervalForRequest = 45
        config.timeoutIntervalForResource = 90
        config.waitsForConnectivity = true
        self.session = URLSession(configuration: config)
    }

    private func gatewayBaseUrl() async -> String {
        await MainActor.run { authStore.normalizedGatewayUrl }
    }

    private func currentAccessToken(forceRefresh: Bool) async throws -> String {
        guard let token = await authStore.ensureFreshAccessToken(force: forceRefresh),
              !token.isEmpty else {
            throw WatchGatewayError.missingToken
        }
        return token
    }

    /// THE ONLY PLACE IN APPLE WATCH CODE THAT ATTACHES A BEARER TOKEN TO AN HTTP REQUEST.
    private func authorizedRequest(
        url: URL,
        method: String,
        token: String,
        configure: (inout URLRequest) throws -> Void
    ) throws -> URLRequest {
        var req = URLRequest(url: url)
        req.httpMethod = method
        req.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        try configure(&req)
        return req
    }

    private func executeWithAuthRetry<Payload>(
        url: URL,
        method: String,
        configure: (inout URLRequest) throws -> Void,
        execute: (URLRequest) async throws -> (Payload, URLResponse)
    ) async throws -> (Payload, URLResponse) {
        let token = try await currentAccessToken(forceRefresh: false)
        let req = try authorizedRequest(url: url, method: method, token: token, configure: configure)
        let (payload, resp) = try await execute(req)
        if let http = resp as? HTTPURLResponse, http.statusCode == 401,
           let fresh = await authStore.ensureFreshAccessToken(force: true),
           !fresh.isEmpty,
           fresh != token {
            let retryReq = try authorizedRequest(url: url, method: method, token: fresh, configure: configure)
            return try await execute(retryReq)
        }
        return (payload, resp)
    }

    private func sendWithAuthRetry(
        url: URL,
        method: String,
        configure: (inout URLRequest) throws -> Void
    ) async throws -> (Data, URLResponse) {
        try await executeWithAuthRetry(url: url, method: method, configure: configure) { req in
            try await session.data(for: req)
        }
    }

    private func streamBytesWithAuthRetry(
        url: URL,
        method: String,
        configure: (inout URLRequest) throws -> Void
    ) async throws -> (URLSession.AsyncBytes, URLResponse) {
        try await executeWithAuthRetry(url: url, method: method, configure: configure) { req in
            try await session.bytes(for: req)
        }
    }

    /// Uploads recorded M4A voice clip from file URL to `/v1/voice/stt`.
    func transcribeAudio(fileURL: URL) async throws -> String {
        let audioData = try Data(contentsOf: fileURL)
        return try await transcribe(
            audioData: audioData,
            filename: fileURL.lastPathComponent.isEmpty ? "watch.m4a" : fileURL.lastPathComponent,
            mimeType: "audio/mp4"
        )
    }

    /// Uploads recorded audio bytes to `/v1/voice/stt` and returns recognized text.
    func transcribe(
        audioData: Data,
        filename: String = "watch.m4a",
        mimeType: String = "audio/mp4"
    ) async throws -> String {
        guard !audioData.isEmpty else { throw WatchGatewayError.emptyAudio }
        let base = await gatewayBaseUrl()
        guard let url = URL(string: "\(base)/v1/voice/stt") else {
            throw WatchGatewayError.invalidUrl
        }

        let boundary = "WebbeeWatch-\(UUID().uuidString)"
        var body = Data()
        body.append("--\(boundary)\r\n".data(using: .utf8)!)
        body.append("Content-Disposition: form-data; name=\"audio\"; filename=\"\(filename)\"\r\n".data(using: .utf8)!)
        body.append("Content-Type: \(mimeType)\r\n\r\n".data(using: .utf8)!)
        body.append(audioData)
        body.append("\r\n--\(boundary)--\r\n".data(using: .utf8)!)

        let (data, resp) = try await sendWithAuthRetry(url: url, method: "POST") { req in
            req.setValue("multipart/form-data; boundary=\(boundary)", forHTTPHeaderField: "Content-Type")
            req.setValue("application/json", forHTTPHeaderField: "Accept")
            req.httpBody = body
        }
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
        onPartialUpdate: (@Sendable (String) -> Void)? = nil
    ) async throws -> WatchChatReply {
        let base = await gatewayBaseUrl()
        guard let sendUrl = URL(string: "\(base)/v1/chat/send") else {
            throw WatchGatewayError.invalidUrl
        }

        var payload: [String: Any] = [
            "text": text,
            "surface": "ios-watch",
            "voice_mode": "live",
        ]
        if let cid = conversationId?.trimmingCharacters(in: .whitespacesAndNewlines), !cid.isEmpty {
            payload["conversation_id"] = cid
        }

        let (data, resp) = try await sendWithAuthRetry(url: sendUrl, method: "POST") { req in
            req.setValue("application/json", forHTTPHeaderField: "Content-Type")
            req.setValue("application/json", forHTTPHeaderField: "Accept")
            req.httpBody = try JSONSerialization.data(withJSONObject: payload)
        }
        try ensureSuccess(resp, data)

        let json = (try? JSONSerialization.jsonObject(with: data) as? [String: Any]) ?? [:]
        let nextConversationId = (json["conversation_id"] as? String) ?? conversationId

        if let directReply = (json["reply"] as? String ?? json["content"] as? String ?? json["text"] as? String)?
            .trimmingCharacters(in: .whitespacesAndNewlines),
           !directReply.isEmpty,
           (json["assistant_message_id"] as? String) == nil {
            return WatchChatReply(text: directReply, conversationId: nextConversationId, assistantMessageId: nil)
        }

        guard let assistantMsgId = json["assistant_message_id"] as? String, !assistantMsgId.isEmpty else {
            throw WatchGatewayError.httpError(500, "Missing assistant_message_id")
        }

        var cursor = "0-0"
        var accumulated = ""

        // Fast path: consume SSE `/v1/chat/turn/{id}/stream` (byte-preserving parser so empty lines dispatch frames).
        if let sseResult = try await streamReplyViaSSE(
            base: base,
            assistantMsgId: assistantMsgId,
            initialCursor: cursor,
            onPartialUpdate: onPartialUpdate
        ) {
            cursor = sseResult.cursor
            accumulated = sseResult.accumulated
            if sseResult.done {
                var finalText = accumulated.trimmingCharacters(in: .whitespacesAndNewlines)
                if finalText.isEmpty {
                    finalText = await fetchPersistedAssistantReply(
                        base: base,
                        conversationId: nextConversationId,
                        assistantMsgId: assistantMsgId
                    ) ?? ""
                }
                return WatchChatReply(text: finalText, conversationId: nextConversationId, assistantMessageId: assistantMsgId)
            }
        }

        // Fallback poll if SSE stream closed early or was unavailable
        let deadline = Date().addingTimeInterval(90)
        while Date() < deadline {
            try Task.checkCancellation()
            guard let pollUrl = URL(
                string: "\(base)/v1/chat/turn/\(assistantMsgId)/live?after=\(cursor)"
            ) else {
                throw WatchGatewayError.invalidUrl
            }

            let (pollData, pollResp) = try await sendWithAuthRetry(url: pollUrl, method: "GET") { pollReq in
                pollReq.setValue("application/json", forHTTPHeaderField: "Accept")
                pollReq.setValue("ios-watch", forHTTPHeaderField: "X-Imperal-Surface")
            }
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
                var finalText = accumulated.trimmingCharacters(in: .whitespacesAndNewlines)
                if finalText.isEmpty {
                    finalText = await fetchPersistedAssistantReply(
                        base: base,
                        conversationId: nextConversationId,
                        assistantMsgId: assistantMsgId
                    ) ?? ""
                }
                return WatchChatReply(text: finalText, conversationId: nextConversationId, assistantMessageId: assistantMsgId)
            }

            try await Task.sleep(nanoseconds: 250_000_000)
        }

        throw WatchGatewayError.timeout
    }

    private struct SSEStreamResult {
        let done: Bool
        let accumulated: String
        let cursor: String
    }

    /// Consumes `/v1/chat/turn/{id}/stream` SSE events using raw byte scanning so blank frame separators are preserved.
    private func streamReplyViaSSE(
        base: String,
        assistantMsgId: String,
        initialCursor: String,
        onPartialUpdate: (@Sendable (String) -> Void)?
    ) async throws -> SSEStreamResult? {
        guard let streamUrl = URL(string: "\(base)/v1/chat/turn/\(assistantMsgId)/stream?after=\(initialCursor)") else {
            return nil
        }

        var streamBytes: URLSession.AsyncBytes
        var response: URLResponse

        do {
            (streamBytes, response) = try await streamBytesWithAuthRetry(url: streamUrl, method: "GET") { req in
                req.setValue("text/event-stream", forHTTPHeaderField: "Accept")
                req.setValue("ios-watch", forHTTPHeaderField: "X-Imperal-Surface")
            }
        } catch is CancellationError {
            throw CancellationError()
        } catch {
            return nil
        }

        guard let http = response as? HTTPURLResponse, (200...299).contains(http.statusCode) else {
            return nil
        }

        var cursor = initialCursor
        var accumulated = ""
        var done = false

        var lineBuffer = Data()
        var currentEvent = ""
        var currentId = ""
        var dataLines: [String] = []

        func dispatchFrame() throws -> Bool {
            guard !dataLines.isEmpty || !currentEvent.isEmpty else {
                currentEvent = ""
                currentId = ""
                dataLines.removeAll(keepingCapacity: true)
                return false
            }
            let eventName = currentEvent.isEmpty ? "message" : currentEvent
            let frameId = currentId
            let payloadStr = dataLines.joined(separator: "\n")
            currentEvent = ""
            currentId = ""
            dataLines.removeAll(keepingCapacity: true)

            if !frameId.isEmpty {
                cursor = frameId
            }

            let parsed: [String: Any]
            if let d = payloadStr.data(using: .utf8),
               let obj = try? JSONSerialization.jsonObject(with: d) as? [String: Any] {
                parsed = obj
            } else {
                parsed = [:]
            }

            if eventName == "token" {
                let delta = (parsed["delta"] as? String) ?? (parsed["text"] as? String) ?? ""
                if !delta.isEmpty {
                    accumulated += delta
                    onPartialUpdate?(accumulated)
                }
            } else if eventName == "done" {
                let finalContent = (parsed["content"] as? String) ?? (parsed["text"] as? String) ?? accumulated
                if !finalContent.isEmpty {
                    accumulated = finalContent
                    onPartialUpdate?(accumulated)
                }
                done = true
                return true
            } else if eventName == "error" {
                let msg = (parsed["error"] as? String)
                    ?? (parsed["detail"] as? String)
                    ?? (parsed["message"] as? String)
                    ?? "Voice stream error"
                throw WatchGatewayError.httpError(500, msg)
            }
            return false
        }

        do {
            for try await byte in streamBytes {
                try Task.checkCancellation()
                if byte == 0x0D { // \r
                    continue
                }
                if byte == 0x0A { // \n
                    let line = String(data: lineBuffer, encoding: .utf8) ?? ""
                    lineBuffer.removeAll(keepingCapacity: true)
                    if line.isEmpty {
                        if try dispatchFrame() {
                            break
                        }
                    } else if line.hasPrefix(":") {
                        continue
                    } else if line.hasPrefix("event:") {
                        currentEvent = line.dropFirst(6).trimmingCharacters(in: .whitespaces)
                    } else if line.hasPrefix("id:") {
                        currentId = line.dropFirst(3).trimmingCharacters(in: .whitespaces)
                    } else if line.hasPrefix("data:") {
                        var val = String(line.dropFirst(5))
                        if val.hasPrefix(" ") {
                            val.removeFirst()
                        }
                        dataLines.append(val)
                    }
                } else {
                    lineBuffer.append(byte)
                }
            }

            if !done && (!lineBuffer.isEmpty || !dataLines.isEmpty) {
                if !lineBuffer.isEmpty, let trailing = String(data: lineBuffer, encoding: .utf8) {
                    if trailing.hasPrefix("data:") {
                        var val = String(trailing.dropFirst(5))
                        if val.hasPrefix(" ") { val.removeFirst() }
                        dataLines.append(val)
                    }
                }
                _ = try dispatchFrame()
            }
        } catch let err as WatchGatewayError {
            throw err
        } catch is CancellationError {
            throw CancellationError()
        } catch {
            // Transport drop mid-stream: return partial progress so caller falls back to /live from `cursor`
            return SSEStreamResult(done: false, accumulated: accumulated, cursor: cursor)
        }

        return SSEStreamResult(done: done, accumulated: accumulated, cursor: cursor)
    }

    /// Recovers persisted assistant reply text if `/live` ended with `done=true` and empty `delta`.
    private func fetchPersistedAssistantReply(
        base: String,
        conversationId: String?,
        assistantMsgId: String
    ) async -> String? {
        var candidateUrls: [URL] = []
        if let cid = conversationId?.trimmingCharacters(in: .whitespacesAndNewlines), !cid.isEmpty,
           let convUrl = URL(string: "\(base)/v1/conversations/\(cid)/messages?limit=10") {
            candidateUrls.append(convUrl)
        }
        if let chatUrl = URL(string: "\(base)/v1/chat/messages?limit=10") {
            candidateUrls.append(chatUrl)
        }

        for url in candidateUrls {
            do {
                let (data, resp) = try await sendWithAuthRetry(url: url, method: "GET") { req in
                    req.setValue("application/json", forHTTPHeaderField: "Accept")
                    req.setValue("ios-watch", forHTTPHeaderField: "X-Imperal-Surface")
                }
                guard let http = resp as? HTTPURLResponse, (200...299).contains(http.statusCode) else {
                    continue
                }
                let rawObj = try? JSONSerialization.jsonObject(with: data)
                let messages: [[String: Any]]
                if let dict = rawObj as? [String: Any] {
                    messages = (dict["messages"] as? [[String: Any]]) ?? (dict["items"] as? [[String: Any]]) ?? []
                } else if let arr = rawObj as? [[String: Any]] {
                    messages = arr
                } else {
                    messages = []
                }
                if let match = messages.first(where: { ($0["id"] as? String) == assistantMsgId }) {
                    let txt = ((match["content"] as? String) ?? (match["text"] as? String) ?? "")
                        .trimmingCharacters(in: .whitespacesAndNewlines)
                    if !txt.isEmpty {
                        return txt
                    }
                }
            } catch {
                continue
            }
        }
        return nil
    }

    /// Synthesizes assistant reply via `/v1/voice/speak` and returns raw audio bytes.
    func speakText(
        text: String,
        mode: String = "live",
        stream: Bool = true,
        turnId: String? = nil
    ) async throws -> Data {
        let base = await gatewayBaseUrl()
        let isLive = mode.trimmingCharacters(in: .whitespacesAndNewlines) == "live"
        let primaryPath = isLive ? "/v1/voice/speak/live" : "/v1/voice/speak"
        guard let primaryUrl = URL(string: "\(base)\(primaryPath)") else {
            throw WatchGatewayError.invalidUrl
        }

        let maxChars = isLive ? 1000 : 1200
        let spokenText = text.count > maxChars ? String(text.prefix(maxChars)) : text
        var speakPayload: [String: Any] = [
            "text": spokenText,
            "mode": mode,
            "stream": stream,
        ]
        if let tid = turnId?.trimmingCharacters(in: .whitespacesAndNewlines), !tid.isEmpty {
            speakPayload["turn_id"] = String(tid.prefix(128))
        }
        let encodedBody = try JSONSerialization.data(withJSONObject: speakPayload)

        let configureSpeak: (inout URLRequest) -> Void = { req in
            req.setValue("application/json", forHTTPHeaderField: "Content-Type")
            req.setValue("ios-watch", forHTTPHeaderField: "X-Imperal-Surface")
            req.httpBody = encodedBody
        }

        var (data, resp) = try await sendWithAuthRetry(
            url: primaryUrl,
            method: "POST",
            configure: configureSpeak
        )

        // Silent fallback to /v1/voice/speak if older gateway has not deployed /v1/voice/speak/live yet
        if isLive,
           let http = resp as? HTTPURLResponse,
           http.statusCode == 404,
           let fallbackUrl = URL(string: "\(base)/v1/voice/speak") {
            (data, resp) = try await sendWithAuthRetry(
                url: fallbackUrl,
                method: "POST",
                configure: configureSpeak
            )
        }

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
