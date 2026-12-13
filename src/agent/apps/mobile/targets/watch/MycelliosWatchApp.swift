import SwiftUI
import WatchConnectivity

/// Minimal watch companion: shows what a Mico is waiting on, approves or answers it, and sends a
/// short reply. It holds no account token; the paired iPhone app performs every request with its
/// own signed-in session (lib/watch-bridge.ts) and answers through WatchConnectivity.
@main
struct MycelliosWatchApp: App {
  @StateObject private var link = PhoneLink()

  var body: some Scene {
    WindowGroup {
      NavigationStack {
        PendingList(link: link)
      }
    }
  }
}

struct PendingAction: Hashable, Identifiable {
  let id: String
  let label: String
}

struct PendingAsk: Hashable, Identifiable {
  let id: String
  let botId: String
  let botName: String
  let runId: String
  let messageId: String
  let text: String
  let actions: [PendingAction]
}

struct MicoEntry: Hashable, Identifiable {
  let id: String
  let name: String
}

final class PhoneLink: NSObject, ObservableObject, WCSessionDelegate {
  @Published var pending: [PendingAsk] = []
  @Published var micos: [MicoEntry] = []
  @Published var status: String?

  override init() {
    super.init()
    guard WCSession.isSupported() else { return }
    WCSession.default.delegate = self
    WCSession.default.activate()
  }

  private func apply(_ context: [String: Any]) {
    let asks = (context["pending"] as? [[String: Any]] ?? []).compactMap { item -> PendingAsk? in
      guard let askId = item["askId"] as? String, let botId = item["botId"] as? String,
        let runId = item["runId"] as? String, let messageId = item["messageId"] as? String
      else { return nil }
      let actions = (item["actions"] as? [[String: Any]] ?? []).compactMap { action -> PendingAction? in
        guard let id = action["id"] as? String, let label = action["label"] as? String else { return nil }
        return PendingAction(id: id, label: label)
      }
      return PendingAsk(
        id: askId, botId: botId, botName: item["botName"] as? String ?? "", runId: runId,
        messageId: messageId, text: item["text"] as? String ?? "", actions: actions)
    }
    let entries = (context["micos"] as? [[String: Any]] ?? []).compactMap { item -> MicoEntry? in
      guard let id = item["botId"] as? String, let name = item["name"] as? String else { return nil }
      return MicoEntry(id: id, name: name)
    }
    DispatchQueue.main.async {
      self.pending = asks
      self.micos = entries
    }
  }

  func session(_ session: WCSession, activationDidCompleteWith state: WCSessionActivationState, error: Error?) {
    apply(session.receivedApplicationContext)
  }

  func session(_ session: WCSession, didReceiveApplicationContext context: [String: Any]) {
    apply(context)
  }

  /// One request to the phone; the phone validates it again before calling the server.
  func send(_ message: [String: Any]) {
    guard WCSession.default.isReachable else {
      status = "Open Mycellios on your iPhone"
      return
    }
    var request = message
    request["requestId"] = UUID().uuidString
    status = "Sending…"
    WCSession.default.sendMessage(request, replyHandler: { reply in
      DispatchQueue.main.async {
        self.status = (reply["ok"] as? Bool) == true ? "Sent" : (reply["error"] as? String ?? "Not sent")
      }
    }, errorHandler: { _ in
      DispatchQueue.main.async { self.status = "Not sent" }
    })
  }
}

struct PendingList: View {
  @ObservedObject var link: PhoneLink

  var body: some View {
    List {
      if let status = link.status {
        Text(status).font(.footnote).foregroundStyle(.secondary)
      }
      Section("Waiting for you") {
        if link.pending.isEmpty {
          Text("Nothing to approve").foregroundStyle(.secondary)
        }
        ForEach(link.pending) { ask in
          NavigationLink(value: ask) {
            VStack(alignment: .leading) {
              Text(ask.botName).font(.headline)
              Text(ask.text).font(.footnote).lineLimit(2)
            }
          }
        }
      }
      Section("Reply") {
        ForEach(link.micos) { mico in
          NavigationLink(value: mico) { Text(mico.name) }
        }
      }
    }
    .navigationTitle("Mycellios")
    .navigationDestination(for: PendingAsk.self) { ask in AskView(link: link, ask: ask) }
    .navigationDestination(for: MicoEntry.self) { mico in ReplyView(link: link, mico: mico) }
  }
}

struct AskView: View {
  @ObservedObject var link: PhoneLink
  let ask: PendingAsk
  @Environment(\.dismiss) private var dismiss

  var body: some View {
    ScrollView {
      VStack(alignment: .leading, spacing: 8) {
        Text(ask.text).font(.footnote)
        ForEach(ask.actions) { action in
          Button(action.label) {
            link.send([
              "kind": "answer", "botId": ask.botId, "runId": ask.runId,
              "messageId": ask.messageId, "answer": action.id,
            ])
            dismiss()
          }
        }
      }
    }
    .navigationTitle(ask.botName)
  }
}

struct ReplyView: View {
  @ObservedObject var link: PhoneLink
  let mico: MicoEntry
  @State private var text = ""
  @Environment(\.dismiss) private var dismiss

  var body: some View {
    VStack {
      TextField("Message", text: $text)
      Button("Send") {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return }
        link.send(["kind": "reply", "botId": mico.id, "text": trimmed])
        dismiss()
      }
      .disabled(text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
    }
    .navigationTitle(mico.name)
  }
}
