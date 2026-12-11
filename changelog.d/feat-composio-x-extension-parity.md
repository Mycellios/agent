### Added

- Connect your own Composio account in Integrations, with Composio's sign-in or a personal `ck_` key, so
  its apps and credits are yours instead of shared.
- Add Postiz, Typefully, Buffer, Blotato, TryPost, BulkPublish, Metricool and Restream to Integrations, each with
  its own sign-in, to publish on social networks from your account.
- Reply to a post on x.com from the Mycellios Chrome extension: mention `@mycellios` in your reply and the post
  goes to your X Mico, with its own conversation. The extension only reads the page, never posts for you, and
  does not use the X API.
- Add an X Mico template and an X page in Integrations with a two-step setup (allow x.com in the extension, then
  add the Mico).
- Replies you send while Mycellios is unreachable wait in the extension and are retried, with a notification if
  one arrives late or cannot be delivered.
- Each person now has their own X Mico: the extension reports "not ready" until that Mico has a model, and the Mico
  no longer opens with a welcome question.

- Connecting Composio is now one click: "Sign in with Composio" is the main action and the key is tucked under
  "Use an API key instead". The dialog explains in plain words how Composio works, where to find a `ck_` key and
  what Composio receives, and offers example requests that open a new chat with the text ready to send.
- Integrations can now show a short guide with how it works, common questions and official sources, and the social
  posting apps include one.
- Every built-in app in Integrations now has its own page, whether or not it is connected: what it does, example
  requests, how it is connected with Sign in again / Change key, a guide with common questions and sources, and a
  confirmed Disconnect. Connecting an app never gives a Mico access to it; the page links to where you choose.
- Connect several accounts of the same app (up to 5), name them, sign in again or disconnect each one, and choose
  which Micos may use each account right on the app's page.
- App pages now show the website, privacy policy and terms of Composio and the posting apps, and apps that are not
  connected yet can also be opened to read about them before connecting.
- Each of these apps has a public guide at mycellios.com/integrations with its server address, steps, common questions
  and an Open in Mycellios button that takes you to its page.
- The new Composio, X and posting-app texts are translated into every language of Agent.

### Changed

- The shared Composio account is no longer available. X and every other app that used it now ask you to connect your
  own Composio account in Integrations (Reconnect with your own Composio), and X can also be used through the Chrome
  extension. Your existing connections are kept and nothing is deleted, but their tools stay off until you reconnect.
