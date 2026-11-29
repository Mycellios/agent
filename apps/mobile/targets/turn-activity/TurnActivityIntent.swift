import AppIntents
import Foundation

/// Posted in the app's process when someone picks an answer on a Live Activity.
let turnActivityAnswerNotification = Notification.Name("MycelliosTurnActivityAnswer")
/// The app's own defaults hold picked answers (at most 10) until JavaScript sends them, so an
/// answer survives a launch in the background before React Native is running.
let turnActivityAnswersKey = "mycellios.turnActivityAnswers"

/// An answer picked on a Live Activity: the Lock Screen, the Dynamic Island or a paired watch's
/// Smart Stack. iOS runs it in the app's process; the app sends it through threads/answer with
/// its own session, where the server checks that the question still waits for that answer.
///
/// Compiled into both the app (modules/mycellios-live-activity) and the widget extension; the
/// two copies must stay identical (plugins/with-apple-companions.test.js checks it).
@available(iOS 17.0, *)
struct AnswerTurnQuestionIntent: LiveActivityIntent {
  static let title: LocalizedStringResource = "Answer"
  static let isDiscoverable = false

  @Parameter(title: "Mico") var botId: String
  @Parameter(title: "Conversation") var threadId: String
  @Parameter(title: "Turn") var runId: String
  @Parameter(title: "Question") var askId: String
  @Parameter(title: "Answer") var answer: String
  @Parameter(title: "Task conversation") var taskThread: Bool

  init() {}

  init(botId: String, threadId: String, runId: String, askId: String, answer: String, taskThread: Bool) {
    self.botId = botId
    self.threadId = threadId
    self.runId = runId
    self.askId = askId
    self.answer = answer
    self.taskThread = taskThread
  }

  func perform() async throws -> some IntentResult {
    let entry: [String: Any] = [
      "requestId": UUID().uuidString, "botId": botId, "threadId": threadId, "runId": runId,
      "askId": askId, "answer": answer, "taskThread": taskThread, "at": Date().timeIntervalSince1970,
    ]
    let defaults = UserDefaults.standard
    let queued = (defaults.array(forKey: turnActivityAnswersKey) as? [[String: Any]] ?? []) + [entry]
    defaults.set(Array(queued.suffix(10)), forKey: turnActivityAnswersKey)
    NotificationCenter.default.post(name: turnActivityAnswerNotification, object: nil)
    return .result()
  }
}
