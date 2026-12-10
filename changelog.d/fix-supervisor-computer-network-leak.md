### Fixed

- Free the network of a stopped computer, so new computers keep starting. Before, stopped
  computers kept their networks until the host ran out of Docker address pools and new
  computers failed to start.
