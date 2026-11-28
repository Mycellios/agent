### Added

- Connect your own Discord bot to a Mico in Settings → Messaging. Enter the bot token and
  application ID once; the token is saved encrypted and never shown again. After you link
  your direct messages, send `/ask` to the bot and your Mico answers there, with the same
  rules and limits as your other chat apps.

### Messaging upgrade notes

- Discord bot connections are off until the server sets `DISCORD_INSTALLS_ENABLED=true` on
  both the API and the worker, with an HTTPS `API_URL`. No database migration is needed.
