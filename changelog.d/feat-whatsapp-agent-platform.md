### Added

- Connect your own WhatsApp agent to a Mico in Settings → Messaging. Paste the agent's API
  key once, then write to the agent in WhatsApp: your first message links your number to that
  Mico, and it answers there with text and files. Only you can write to the agent, and
  WhatsApp does not end-to-end encrypt its messages, so Meta can read them and Mycellios keeps
  them in the Mico's conversation. One Mico can have one WhatsApp agent, and each account can
  connect up to five.

### Messaging upgrade notes

- WhatsApp agent connections are off until the server sets `WHATSAPP_AGENT_INSTALLS_ENABLED=true`
  on both the API and the worker. No public URL is needed. Apply the additive
  `20261211120000_whatsapp_agent_poll_cursor` migration (one empty column) before the new
  release; the previous release ignores it.
