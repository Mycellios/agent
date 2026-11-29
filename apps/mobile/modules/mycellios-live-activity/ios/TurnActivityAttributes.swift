import ActivityKit
import Foundation

/// A running Mico turn on the Lock Screen and in the Dynamic Island.
///
/// Compiled into both the app (modules/mycellios-live-activity) and the widget extension; the
/// two copies must stay identical (lib/apple-companions.test.ts checks it). ContentState's keys
/// are the `content-state` keys of packages/adapters/src/live-activity-push.ts.
struct TurnActivityAttributes: ActivityAttributes {
  public struct ContentState: Codable, Hashable {
    /// working, waiting, done, failed or stopped.
    var phase: String
    var line: String
    /// Seconds since 1970 when the turn started.
    var startedAt: Double
    /// While waiting on an ordinary question with fixed answers: the message holding it.
    var askId: String?
    /// The waiting run, which threads/answer needs with the message.
    var runId: String?
    /// The answers, only when notification previews are allowed (their labels are content).
    var actions: [TurnActivityAction]?
    /// The question is in a task conversation rather than the Mico's main chat.
    var taskThread: Bool?
  }

  var botId: String
  var threadId: String
  var botName: String
}

/// One fixed answer of a waiting question.
struct TurnActivityAction: Codable, Hashable {
  var id: String
  var label: String
}
