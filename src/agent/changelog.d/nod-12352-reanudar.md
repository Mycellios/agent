### Fixed

- When Muse declines a request for insufficient Credits, a Mico can continue with an authorized backup. Desktop can now use a backup authenticated by the server without receiving the provider key.
- Eligible server webhooks can try again after temporary model failures before any answer or tool use. Retries stop after four waits and respect existing spending permissions.
