import ActivityKit
import SwiftUI
import WidgetKit

@main
struct MycelliosTurnActivityBundle: WidgetBundle {
  var body: some Widget {
    TurnActivityWidget()
  }
}

private func symbol(for phase: String) -> String {
  switch phase {
  case "waiting": return "questionmark.bubble"
  case "done": return "checkmark.circle"
  case "failed": return "exclamationmark.triangle"
  case "stopped": return "stop.circle"
  default: return "sparkles"
  }
}

private func threadURL(_ attributes: TurnActivityAttributes) -> URL? {
  var components = URLComponents()
  components.scheme = "mycellios"
  components.host = "thread"
  components.queryItems = [
    URLQueryItem(name: "botId", value: attributes.botId),
    URLQueryItem(name: "threadId", value: attributes.threadId),
  ]
  // With private previews the activity shows the app's name, not the Mico's; the chat looks it up.
  if attributes.botName != "Mycellios" {
    components.queryItems?.append(URLQueryItem(name: "name", value: attributes.botName))
  }
  return components.url
}

private struct Elapsed: View {
  let state: TurnActivityAttributes.ContentState
  var body: some View {
    if state.phase == "working" || state.phase == "waiting" {
      Text(Date(timeIntervalSince1970: state.startedAt), style: .timer)
        .monospacedDigit()
        .frame(maxWidth: 56)
    } else {
      Image(systemName: symbol(for: state.phase))
    }
  }
}

/// Buttons for a waiting ordinary question, when the server sent its answers (previews allowed).
/// Each one runs AnswerTurnQuestionIntent in the app, which answers through threads/answer.
private struct Answers: View {
  let attributes: TurnActivityAttributes
  let state: TurnActivityAttributes.ContentState
  var body: some View {
    if #available(iOS 17.0, *) {
      if state.phase == "waiting", let askId = state.askId, let runId = state.runId,
        let actions = state.actions, !actions.isEmpty
      {
        HStack(spacing: 8) {
          ForEach(Array(actions.prefix(4)), id: \.id) { action in
            Button(
              intent: AnswerTurnQuestionIntent(
                botId: attributes.botId, threadId: attributes.threadId, runId: runId, askId: askId,
                answer: action.id, taskThread: state.taskThread == true)
            ) {
              Text(action.label).lineLimit(1)
            }
            .buttonStyle(.bordered)
          }
        }
      }
    }
  }
}

struct TurnActivityWidget: Widget {
  var body: some WidgetConfiguration {
    ActivityConfiguration(for: TurnActivityAttributes.self) { context in
      VStack(alignment: .leading, spacing: 8) {
        HStack(alignment: .center, spacing: 12) {
          Image(systemName: symbol(for: context.state.phase))
            .font(.title2)
          VStack(alignment: .leading, spacing: 2) {
            Text(context.attributes.botName).font(.headline).lineLimit(1)
            Text(context.state.line).font(.subheadline).foregroundStyle(.secondary).lineLimit(2)
          }
          Spacer()
          Elapsed(state: context.state)
        }
        Answers(attributes: context.attributes, state: context.state)
      }
      .padding()
      .widgetURL(threadURL(context.attributes))
    } dynamicIsland: { context in
      DynamicIsland {
        DynamicIslandExpandedRegion(.leading) {
          Label(context.attributes.botName, systemImage: symbol(for: context.state.phase))
            .lineLimit(1)
        }
        DynamicIslandExpandedRegion(.trailing) {
          Elapsed(state: context.state)
        }
        DynamicIslandExpandedRegion(.bottom) {
          VStack(alignment: .leading, spacing: 6) {
            Text(context.state.line).lineLimit(2)
            Answers(attributes: context.attributes, state: context.state)
          }
        }
      } compactLeading: {
        Image(systemName: symbol(for: context.state.phase))
      } compactTrailing: {
        Elapsed(state: context.state)
      } minimal: {
        Image(systemName: symbol(for: context.state.phase))
      }
      .widgetURL(threadURL(context.attributes))
    }
  }
}
