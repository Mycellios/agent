### Changed

- Make Micos on Anthropic models start replying sooner and cost less when their memory, notes
  or routine history changed since the last turn. Before, the whole instructions were sent
  uncached again; now only the part that changed is.
