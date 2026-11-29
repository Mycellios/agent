### Added

- Move your Micos to another Mycellios server from Settings → Transfer. The file is encrypted
  with a passphrase you choose, holds conversations, memory notes, skills and a list of files,
  and includes a credential only when you tick it. Importing the same file twice does not
  duplicate anything.
- A light self-hosted server for one person: one process with its own database runs the API, the
  jobs and the web app (`docker-compose.light.yml` or `npm run dev:light`).
