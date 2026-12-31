### Fixed

- Micos that use GPT-6.2 or later through a ChatGPT sign-in reuse their instructions between
  model calls. Before, every call read them again in full, which used up the plan's limits faster.
