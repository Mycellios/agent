import ActivityKit
import ExpoModulesCore
import WatchConnectivity

/// Live Activities for running turns and the WatchConnectivity relay for the watch companion.
/// Only built when MYCELLIOS_APPLE_COMPANIONS=1 (plugins/with-apple-companions.js); the JS side
/// (lib/live-activity.ts, lib/watch-bridge.ts) treats a missing module as "not supported".
public class MycelliosLiveActivityModule: Module {
  private let watch = WatchRelay()
  private let tokens = TokenCache()
  private var answerObserver: NSObjectProtocol?
  /// Set in Info.plist by the config plugin; without it the module stays inert.
  private static var enabled: Bool {
    Bundle.main.object(forInfoDictionaryKey: "MycelliosAppleCompanions") as? Bool == true
  }

  public func definition() -> ModuleDefinition {
    Name("MycelliosLiveActivity")
    Events("onActivityToken", "onPushToStartToken", "onActivityAnswer", "onWatchRequest")

    OnCreate {
      guard Self.enabled else { return }
      self.watch.onRequest = { [weak self] request in
        self?.sendEvent("onWatchRequest", request)
      }
      self.watch.activate()
      // An answer picked on a Live Activity (AnswerTurnQuestionIntent): JavaScript takes it.
      self.answerObserver = NotificationCenter.default.addObserver(
        forName: turnActivityAnswerNotification, object: nil, queue: nil
      ) { [weak self] _ in
        self?.sendEvent("onActivityAnswer", [:])
      }
      // Activities the server started (push-to-start) report their own update tokens here too.
      if #available(iOS 16.2, *) {
        for activity in Activity<TurnActivityAttributes>.activities { self.observeTokens(activity) }
        Task { [weak self] in
          for await activity in Activity<TurnActivityAttributes>.activityUpdates {
            self?.observeTokens(activity)
          }
        }
      }
      if #available(iOS 17.2, *) {
        Task { [weak self] in
          for await data in Activity<TurnActivityAttributes>.pushToStartTokenUpdates {
            let token = data.map { String(format: "%02x", $0) }.joined()
            self?.tokens.setStart(token)
            self?.sendEvent("onPushToStartToken", ["token": token])
          }
        }
      }
    }

    OnDestroy {
      if let observer = self.answerObserver { NotificationCenter.default.removeObserver(observer) }
    }

    /// Answers picked on a Live Activity in the last ten minutes; each is returned once.
    Function("takeAnswers") { () -> [[String: Any]] in
      let defaults = UserDefaults.standard
      let queued = defaults.array(forKey: turnActivityAnswersKey) as? [[String: Any]] ?? []
      defaults.removeObject(forKey: turnActivityAnswersKey)
      let oldest = Date().timeIntervalSince1970 - 600
      return queued.filter { (($0["at"] as? Double) ?? 0) >= oldest }
    }

    /// Tokens reported before JavaScript subscribed; it registers them once it starts listening.
    Function("pendingTokens") { () -> [String: Any] in
      let snapshot = self.tokens.snapshot()
      var result: [String: Any] = ["activities": snapshot.activities]
      if let start = snapshot.start { result["start"] = start }
      return result
    }

    Function("isSupported") { () -> Bool in
      guard Self.enabled else { return false }
      if #available(iOS 16.2, *) {
        return ActivityAuthorizationInfo().areActivitiesEnabled
      }
      return false
    }

    AsyncFunction("start") { (botId: String, threadId: String, botName: String, state: [String: Any]) -> String? in
      guard #available(iOS 16.2, *), let content = Self.contentState(state) else { return nil }
      // One activity per conversation: a new turn replaces the previous one.
      for activity in Activity<TurnActivityAttributes>.activities where activity.attributes.threadId == threadId {
        await activity.end(nil, dismissalPolicy: .immediate)
      }
      let attributes = TurnActivityAttributes(botId: botId, threadId: threadId, botName: botName)
      let activity = try Activity.request(
        attributes: attributes,
        content: ActivityContent(state: content, staleDate: Date().addingTimeInterval(15 * 60)),
        pushType: .token)
      self.observeTokens(activity)
      return activity.id
    }

    AsyncFunction("update") { (activityId: String, state: [String: Any], end: Bool) in
      guard #available(iOS 16.2, *), let content = Self.contentState(state) else { return }
      for activity in Activity<TurnActivityAttributes>.activities where activity.id == activityId {
        // The open app does not know the server's answer offer; keep it while still waiting.
        var state = content
        let current = activity.content.state
        if state.askId == nil, state.phase == "waiting", current.phase == "waiting" {
          state.askId = current.askId
          state.runId = current.runId
          state.actions = current.actions
          state.taskThread = current.taskThread
        }
        let next = ActivityContent(state: state, staleDate: Date().addingTimeInterval(15 * 60))
        if end {
          await activity.end(next, dismissalPolicy: .after(Date().addingTimeInterval(15 * 60)))
        } else {
          await activity.update(next)
        }
      }
    }

    AsyncFunction("endAll") {
      guard #available(iOS 16.2, *) else { return }
      for activity in Activity<TurnActivityAttributes>.activities {
        await activity.end(nil, dismissalPolicy: .immediate)
      }
    }

    Function("setWatchContext") { (context: [String: Any]) in
      self.watch.setContext(context)
    }

    Function("replyToWatch") { (requestId: String, ok: Bool, error: String?) in
      self.watch.reply(requestId, ok: ok, error: error)
    }
  }

  /// Relays each activity's push token once per activity, whoever started it.
  @available(iOS 16.2, *)
  private func observeTokens(_ activity: Activity<TurnActivityAttributes>) {
    guard tokens.observe(activity.id) else { return }
    let attributes = activity.attributes
    Task { [weak self] in
      for await data in activity.pushTokenUpdates {
        let token = data.map { String(format: "%02x", $0) }.joined()
        let payload = [
          "activityId": activity.id, "threadId": attributes.threadId, "botId": attributes.botId, "token": token,
        ]
        self?.tokens.setActivity(activity.id, payload)
        self?.sendEvent("onActivityToken", payload)
      }
    }
  }

  @available(iOS 16.2, *)
  private static func contentState(_ value: [String: Any]) -> TurnActivityAttributes.ContentState? {
    guard let phase = value["phase"] as? String, let line = value["line"] as? String,
      let startedAt = (value["startedAt"] as? NSNumber)?.doubleValue
    else { return nil }
    let actions = (value["actions"] as? [[String: Any]])?.prefix(4).compactMap { item -> TurnActivityAction? in
      guard let id = item["id"] as? String, let label = item["label"] as? String else { return nil }
      return TurnActivityAction(id: String(id.prefix(64)), label: String(label.prefix(40)))
    }
    return TurnActivityAttributes.ContentState(
      phase: phase, line: String(line.prefix(120)), startedAt: startedAt, askId: value["askId"] as? String,
      runId: value["runId"] as? String, actions: actions.map { Array($0) }, taskThread: value["taskThread"] as? Bool)
  }
}

/// The latest push-to-start token and activity tokens, bounded, for a late JavaScript listener.
final class TokenCache {
  private let queue = DispatchQueue(label: "com.mycellios.live-activity-tokens")
  private var observed = Set<String>()
  private var activities: [String: [String: String]] = [:]
  private var start: String?

  func observe(_ id: String) -> Bool { queue.sync { observed.insert(id).inserted } }
  func setStart(_ token: String) { queue.sync { start = token } }
  func setActivity(_ id: String, _ payload: [String: String]) {
    queue.sync {
      activities[id] = payload
      if activities.count > 20, let first = activities.keys.first(where: { $0 != id }) {
        activities.removeValue(forKey: first)
      }
    }
  }
  func snapshot() -> (start: String?, activities: [[String: String]]) {
    queue.sync { (start, Array(activities.values)) }
  }
}

/// Holds each watch request's reply handler until JavaScript answers it, or times it out.
final class WatchRelay: NSObject, WCSessionDelegate {
  var onRequest: (([String: Any]) -> Void)?
  private var pending: [String: ([String: Any]) -> Void] = [:]
  private let queue = DispatchQueue(label: "com.mycellios.watch-relay")

  func activate() {
    guard WCSession.isSupported() else { return }
    WCSession.default.delegate = self
    WCSession.default.activate()
  }

  func setContext(_ context: [String: Any]) {
    guard WCSession.isSupported(), WCSession.default.activationState == .activated,
      WCSession.default.isPaired, WCSession.default.isWatchAppInstalled
    else { return }
    try? WCSession.default.updateApplicationContext(context)
  }

  func reply(_ requestId: String, ok: Bool, error: String?) {
    queue.async {
      guard let handler = self.pending.removeValue(forKey: requestId) else { return }
      var message: [String: Any] = ["ok": ok]
      if let error { message["error"] = String(error.prefix(120)) }
      handler(message)
    }
  }

  func session(_ session: WCSession, didReceiveMessage message: [String: Any], replyHandler: @escaping ([String: Any]) -> Void) {
    guard let requestId = message["requestId"] as? String, requestId.count <= 64 else {
      replyHandler(["ok": false])
      return
    }
    queue.async {
      if self.pending.count >= 20 {
        replyHandler(["ok": false, "error": "Busy"])
        return
      }
      self.pending[requestId] = replyHandler
      self.queue.asyncAfter(deadline: .now() + 20) {
        self.pending.removeValue(forKey: requestId)?(["ok": false, "error": "Timed out"])
      }
      DispatchQueue.main.async { self.onRequest?(message) }
    }
  }

  func session(_ session: WCSession, activationDidCompleteWith state: WCSessionActivationState, error: Error?) {}
  func sessionDidBecomeInactive(_ session: WCSession) {}
  func sessionDidDeactivate(_ session: WCSession) { WCSession.default.activate() }
}
